/**
 * Host half of the hardware monitor.
 *
 * Collects live metrics from /proc and /sys on Linux and from Node's os module
 * everywhere else, and exposes them as JSON on a local HTTP route consumed by
 * the browser half. No privileged access is required.
 */
import os from 'node:os'
import fs from 'node:fs'
import { execFile } from 'node:child_process'

const SNAPSHOT_PATH = '/api/local/hardware-monitor/snapshot'

function num(value) {
  // Number(null) and Number('') are 0, which would turn a missing reading into
  // a real 0% one; only an actual number (or numeric string) counts.
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function readText(path) {
  try {
    return fs.readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readFirstLine(path) {
  const text = readText(path)
  if (text === null) return null
  const line = text.split('\n')[0]
  return line === undefined ? null : line.trim()
}

function firstValue(paths) {
  for (const path of paths) {
    const value = readFirstLine(path)
    if (value !== null && value !== '') return value
  }
  return null
}

/** Current CPU frequencies in MHz, averaged over logical CPUs. */
function cpuFrequencyMhz() {
  const values = []

  // sysfs cpufreq reports one scaling_cur_freq per logical CPU, in kHz.
  try {
    for (const entry of fs.readdirSync('/sys/devices/system/cpu')) {
      if (!/^cpu\d+$/.test(entry)) continue
      const khz = num(readFirstLine(`/sys/devices/system/cpu/${entry}/cpufreq/scaling_cur_freq`))
      if (khz !== null && khz > 0) values.push(khz / 1000)
    }
  } catch {
    // No cpufreq support; fall through to /proc/cpuinfo.
  }

  if (values.length === 0) {
    const cpuinfo = readText('/proc/cpuinfo')
    if (cpuinfo) {
      for (const match of cpuinfo.matchAll(/^cpu MHz\s*:\s*([\d.]+)/gm)) {
        const mhz = Number(match[1])
        if (Number.isFinite(mhz) && mhz > 0) values.push(mhz)
      }
    }
  }

  if (values.length === 0) return null
  const avg = values.reduce((a, b) => a + b, 0) / values.length
  return { avg: Math.round(avg), peak: Math.round(Math.max(...values)) }
}

/** CPU package temperature in °C, from coretemp hwmon or the thermal zones. */
function cpuTemperature() {
  try {
    for (const entry of fs.readdirSync('/sys/class/hwmon')) {
      const base = `/sys/class/hwmon/${entry}`
      if (readFirstLine(`${base}/name`) !== 'coretemp') continue
      const readings = []
      for (const file of fs.readdirSync(base)) {
        if (!/^temp\d+_input$/.test(file)) continue
        const milli = num(readFirstLine(`${base}/${file}`))
        if (milli !== null && milli > 0) readings.push(milli / 1000)
      }
      // temp1 is the package sensor; the rest are cores.
      if (readings.length > 0) {
        return { celsius: Math.round(readings[0]), peak: Math.round(Math.max(...readings)) }
      }
    }
  } catch {
    // coretemp absent; try the thermal zones below.
  }

  try {
    const readings = []
    for (const entry of fs.readdirSync('/sys/class/thermal')) {
      if (!entry.startsWith('thermal_zone')) continue
      const type = readFirstLine(`/sys/class/thermal/${entry}/type`) || ''
      if (!/x86_pkg_temp|acpitz|TCPU|cpu/i.test(type)) continue
      const milli = num(readFirstLine(`/sys/class/thermal/${entry}/temp`))
      if (milli !== null && milli > 0) readings.push(milli / 1000)
    }
    if (readings.length > 0) {
      const hottest = Math.round(Math.max(...readings))
      return { celsius: hottest, peak: hottest }
    }
  } catch {
    return null
  }
  return null
}

/**
 * The aggregate `cpu` line is the FIRST line of /proc/stat; the trailing lines
 * are per-CPU and irq counters, and the file ends in a newline, so reading from
 * the last newline yields an empty string.
 * @param {string | null} text raw /proc/stat contents
 * @returns {{ idle: number, total: number } | null} cumulative idle and total jiffies
 */
function parseProcStat(text) {
  if (!text) return null
  const line = text.split('\n').find(entry => entry.startsWith('cpu '))
  if (line === undefined) return null
  const parts = line.trim().split(/\s+/).slice(1).map(Number)
  // user nice system idle iowait irq softirq steal guest guest_nice
  if (parts.length < 8 || parts.slice(0, 8).some(n => !Number.isFinite(n))) return null
  const idle = parts[3] + (parts[4] || 0)
  const total = parts.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)
  return { idle, total }
}

let lastCpu = null
let cpuUsage = null
let cpuSampledAt = 0

// Two browser tabs poll the same route; sampling again within this window
// would difference near-zero jiffies and report a noisy figure.
const MIN_SAMPLE_INTERVAL_MS = 500

function sampleCpu() {
  const now = Date.now()
  if (now - cpuSampledAt >= MIN_SAMPLE_INTERVAL_MS) {
    const current = parseProcStat(readText('/proc/stat'))
    if (current) {
      if (lastCpu) {
        const dt = current.total - lastCpu.total
        const di = current.idle - lastCpu.idle
        if (dt > 0) cpuUsage = Math.max(0, Math.min(100, (1 - di / dt) * 100))
      }
      lastCpu = current
      cpuSampledAt = now
    }
  }
  if (cpuUsage === null) {
    const cpus = os.cpus()
    if (cpus.length) {
      let idle = 0
      let total = 0
      for (const cpu of cpus) {
        for (const [key, value] of Object.entries(cpu.times)) {
          total += value
          if (key === 'idle') idle += value
        }
      }
      // os.cpus() returns cumulative times since boot: an average, not an instant.
      if (total > 0) cpuUsage = (1 - idle / total) * 100
    }
  }
  const freq = cpuFrequencyMhz()
  const temp = cpuTemperature()
  return {
    usage: cpuUsage === null ? null : Math.round(cpuUsage * 10) / 10,
    cores: os.cpus().length,
    model: os.cpus()[0]?.model || null,
    load: os.loadavg().map(n => Math.round(n * 100) / 100),
    freqMhz: freq ? freq.avg : null,
    freqPeakMhz: freq ? freq.peak : null,
    tempCelsius: temp ? temp.celsius : null,
    tempPeakCelsius: temp ? temp.peak : null,
  }
}

function sampleMemory() {
  let total = null
  let available = null
  const meminfo = readText('/proc/meminfo')
  if (meminfo) {
    const lines = meminfo.split('\n')
    const get = (key) => {
      const line = lines.find(l => l.startsWith(key + ':'))
      if (!line) return null
      const match = line.match(/(\d+)\s*kB/)
      return match ? Number(match[1]) * 1024 : null
    }
    total = get('MemTotal')
    available = get('MemAvailable') ?? get('MemFree')
  }
  if (total === null) {
    total = os.totalmem()
    available = os.freemem()
  }
  const used = total - available
  return {
    total,
    used,
    available,
    percent: total > 0 ? Math.round((used / total) * 1000) / 10 : null,
  }
}

function sampleDisk() {
  const result = {}
  // Prefer the filesystem holding the workspace, so the number reflects the
  // volume DSH actually runs on.
  const candidate = process.cwd()
  try {
    const entries = readText('/proc/mounts')?.split('\n') ?? []
    let longest = null
    for (const line of entries) {
      const fields = line.split(/\s+/)
      const mount = fields[1]
      if (!mount || !candidate.startsWith(mount)) continue
      if (longest === null || mount.length > longest[1].length) longest = fields
    }
    if (longest) {
      const stat = fs.statfsSync(longest[1])
      const total = stat.blocks * stat.bsize
      const free = stat.bavail * stat.bsize
      result.path = longest[1]
      result.total = total
      result.free = free
      result.used = total - free
      result.percent = total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : null
    }
  } catch {
    // statfsSync may be unavailable; the fallback below still answers.
  }
  if (result.total === undefined) {
    try {
      const stat = fs.statfsSync('/')
      const total = stat.blocks * stat.bsize
      const free = stat.bavail * stat.bsize
      result.path = '/'
      result.total = total
      result.free = free
      result.used = total - free
      result.percent = total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : null
    } catch {
      result.path = null
      result.total = null
      result.free = null
      result.used = null
      result.percent = null
    }
  }
  return result
}

let lastNet = null
let netRates = { rxBytesPerSec: null, txBytesPerSec: null }

function sampleNetwork() {
  let rxBytes = 0
  let txBytes = 0
  // Per-interface counters, so one primary NIC can be reported on its own.
  const perInterface = []
  const netdev = readText('/proc/net/dev')
  if (netdev) {
    for (const line of netdev.split('\n').slice(2)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 10) continue
      const name = parts[0].replace(/:$/, '')
      if (name === 'lo') continue
      const rx = Number(parts[1]) || 0
      const tx = Number(parts[9]) || 0
      rxBytes += rx
      txBytes += tx
      perInterface.push({ name, rx, tx })
    }
  }

  // The primary NIC is the one carrying the default route; fall back to the
  // busiest non-virtual interface.
  const primaryName = (readText('/proc/net/route') || '')
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/))
    .find(fields => fields[1] === '00000000' && fields[0] !== 'lo')?.[0]
    ?? null
  const primary = perInterface.find(item => item.name === primaryName)
    ?? perInterface
      .filter(item => !/^(docker|veth|br-|virbr|tun|tap|wg)/.test(item.name))
      .sort((a, b) => (b.rx + b.tx) - (a.rx + a.tx))[0]
    ?? null
  const now = Date.now()
  // Rates are differenced against the previous sample of the SAME interface,
  // so switching the reported NIC cannot produce a bogus spike.
  if (lastNet && now > lastNet.at && lastNet.primary === (primary?.name ?? null)) {
    const seconds = (now - lastNet.at) / 1000
    netRates = {
      rxBytesPerSec: Math.max(0, ((primary?.rx ?? 0) - lastNet.rx) / seconds),
      txBytesPerSec: Math.max(0, ((primary?.tx ?? 0) - lastNet.tx) / seconds),
    }
  } else if (!lastNet) {
    netRates = { rxBytesPerSec: null, txBytesPerSec: null }
  }
  if (primary) lastNet = { at: now, rx: primary.rx, tx: primary.tx, primary: primary.name }

  const primaryAddress = primary
    ? Object.values(os.networkInterfaces())
      .flat()
      .filter(i => i && !i.internal && i.address)
      .find(i => true)?.address
    : null
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter(i => i && !i.internal)
    .map(i => i.address)

  return {
    rxBytes,
    txBytes,
    rxBytesPerSec: netRates.rxBytesPerSec,
    txBytesPerSec: netRates.txBytesPerSec,
    primary: primary ? primary.name : null,
    primaryRxBytes: primary ? primary.rx : null,
    primaryTxBytes: primary ? primary.tx : null,
    addresses: addresses.slice(0, 5),
    primaryAddress,
  }
}

function run(command, args, timeoutMs = 1500) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 256 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout)
    })
  })
}

/**
 * Resolve a human-readable name for one PCI display device.
 * @param {string} slotName PCI slot such as "0000:00:02.0"
 * @returns {Promise<string | null>} the advertised controller name
 */
async function pciDisplayName(slotName) {
  const output = await run('lspci', ['-mm', '-s', slotName])
  if (!output) return null
  // Machine-readable output: slot "class" "vendor" "device" ...
  const fields = [...output.matchAll(/"([^"]*)"/g)].map(m => m[1])
  if (fields.length >= 3) {
    const vendor = fields[1].replace(/^(Intel Corporation|NVIDIA Corporation|Advanced Micro Devices.*|AMD)$/i, m => m)
    return `${vendor} ${fields[2]}`.trim()
  }
  return null
}

/**
 * Approximate GPU load from the clock duty cycle. Integrated GPUs (i915)
 * expose no busy counter, so the current clock's position between idle and
 * boost frequency is the only available signal. It tracks real load poorly at
 * the low end but distinguishes idle from busy.
 * @param {number | null} current current clock in MHz
 * @param {number | null} min clock at idle in MHz
 * @param {number | null} max clock at boost in MHz
 * @returns {number | null} 0-100, or null when the clocks are unknown
 */
function dutyCyclePercent(current, min, max) {
  if (current === null || max === null || max <= 0) return null
  const idle = min === null || min < 0 ? 0 : min
  if (max <= idle) return current >= max ? 100 : 0
  const ratio = (current - idle) / (max - idle)
  return Math.round(Math.max(0, Math.min(1, ratio)) * 1000) / 10
}

function hwmonDirectoryNamed(name) {
  try {
    for (const entry of fs.readdirSync('/sys/class/hwmon')) {
      const base = `/sys/class/hwmon/${entry}`
      if (readFirstLine(`${base}/name`) === name) return base
    }
  } catch {
    return null
  }
  return null
}

function readDrmCards() {
  const cards = []
  try {
    for (const entry of fs.readdirSync('/sys/class/drm')) {
      const match = /^card(\d+)$/.exec(entry)
      if (!match) continue
      const base = `/sys/class/drm/${entry}`
      const device = `${base}/device`
      const vendor = readFirstLine(`${device}/vendor`)
      if (!vendor) continue
      cards.push({
        index: Number(match[1]),
        base,
        vendor,
        deviceId: readFirstLine(`${device}/device`),
        slotName: (readText(`${device}/uevent`) || '').match(/PCI_SLOT_NAME=(\S+)/)?.[1] ?? null,
        driver: (readText(`${device}/uevent`) || '').match(/DRIVER=(\S+)/)?.[1] ?? null,
        busy: num(firstValue([`${device}/gpu_busy_percent`, `${base}/device/gpu_busy_percent`])),
        // gt_act_freq_mhz is the live activity clock (0 while parked); gt_cur_freq_mhz
        // is the request clock, which idles high and would overstate the load.
        actMhz: num(firstValue([`${base}/gt_act_freq_mhz`, `${device}/gt_act_freq_mhz`])),
        freqMhz: num(firstValue([`${base}/gt_cur_freq_mhz`, `${device}/gt_cur_freq_mhz`])),
        freqMaxMhz: num(firstValue([`${base}/gt_max_freq_mhz`, `${device}/gt_max_freq_mhz`])),
        freqMinMhz: num(firstValue([`${base}/gt_min_freq_mhz`, `${device}/gt_min_freq_mhz`])),
      })
    }
  } catch {
    return []
  }
  return cards
}

/** Temperature of the GPU itself, from its driver's hwmon node. */
function gpuTemperature(driver) {
  if (!driver) return null
  const base = hwmonDirectoryNamed(driver)
  if (!base) return null
  for (const file of fs.readdirSync(base)) {
    if (!/^temp\d+_input$/.test(file)) continue
    const milli = num(readFirstLine(`${base}/${file}`))
    if (milli !== null && milli > 0) return Math.round(milli / 1000)
  }
  return null
}

async function sampleGpu() {
  const nvidia = await run('nvidia-smi', [
    '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,clocks.current.graphics',
    '--format=csv,noheader,nounits',
  ])
  if (nvidia) {
    const devices = []
    for (const line of nvidia.trim().split('\n')) {
      const parts = line.split(',').map(s => s.trim())
      if (parts.length < 5) continue
      devices.push({
        name: parts[0] || 'NVIDIA GPU',
        utilization: num(parts[1]),
        memoryUsed: num(parts[2]) === null ? null : num(parts[2]) * 1024 * 1024,
        memoryTotal: num(parts[3]) === null ? null : num(parts[3]) * 1024 * 1024,
        temperature: num(parts[4]),
        freqMhz: num(parts[5]),
        freqMaxMhz: null,
        memoryType: 'dedicated',
      })
    }
    if (devices.length > 0) return devices
  }

  // Integrated or non-NVIDIA GPU: describe it from DRM and PCI, and read the
  // driver's own frequency/temperature nodes where the kernel exposes them.
  const devices = []
  for (const card of readDrmCards()) {
    const name = (await pciDisplayName(card.slotName)) || card.driver || `card${card.index}`
    devices.push({
      name,
      // Prefer the driver's own counter; otherwise estimate from the live
      // activity clock, which sits near 0 while the GPU is parked.
      utilization: card.busy ?? dutyCyclePercent(
        card.actMhz === null ? card.freqMhz : card.actMhz,
        card.actMhz === null ? card.freqMinMhz : 0,
        card.freqMaxMhz,
      ),
      memoryUsed: null,
      memoryTotal: null,
      temperature: gpuTemperature(card.driver),
      freqMhz: card.freqMhz,
      freqMaxMhz: card.freqMaxMhz,
      memoryType: 'shared',
    })
  }
  return devices
}

async function collect() {
  return {
    at: Date.now(),
    hostname: os.hostname(),
    platform: os.platform(),
    cpu: sampleCpu(),
    memory: sampleMemory(),
    disk: sampleDisk(),
    network: sampleNetwork(),
    gpu: await sampleGpu(),
  }
}

export const inject = ['webServer']

export function apply(ctx) {
  const webserver = ctx.webServer ?? ctx.get('webServer')
  if (webserver === undefined) {
    console.warn('[hardware-monitor] webServer service unavailable; metrics route not registered')
    return
  }

  const dispose = webserver.register({
    kind: 'exact',
    path: SNAPSHOT_PATH,
    resource: async () => {
      const snapshot = await collect()
      return new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    },
  })
  ctx.effect(() => dispose, 'hardware-monitor: metrics route')
}

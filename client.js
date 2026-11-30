window.__ModuleLoader__.load({
  id: '@garyliug/dsh-hardware-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React
    const SNAPSHOT_URL = '/api/local/hardware-monitor/snapshot'
    const STORAGE_KEY = 'hardware-monitor.ui.v2'
    const NS = 'hardwareMonitor'

    const DICT = {
      en: {
        title: 'Hardware monitor', expand: 'Show details', collapse: 'Hide details',
        choose: 'Show all metrics', cpu: 'CPU', memory: 'Mem', gpu: 'GPU', disk: 'Disk', net: 'Net',
        temp: 'Temp', freq: 'Freq', usage: 'Usage', cores: 'Cores', load: 'Load',
        used: 'Used', available: 'Available', free: 'Free', of: 'of',
        utilization: 'Load', vram: 'VRAM', vramShared: 'Shared with system',
        download: 'Down', upload: 'Up', total: 'Total',
        noGpu: 'No GPU detected', loading: 'Loading…',
        connectionError: 'Connection error', updated: 'Updated',
      },
      zh: {
        title: '硬件监视器', expand: '展开详情', collapse: '收起详情',
        choose: '显示全部指标', cpu: 'CPU', memory: '内存', gpu: '显卡', disk: '磁盘', net: '网络',
        temp: '温度', freq: '频率', usage: '占用', cores: '核心', load: '负载',
        used: '已用', available: '可用', free: '空闲', of: '/',
        utilization: '负载', vram: '显存', vramShared: '与系统共享',
        download: '下行', upload: '上行', total: '累计',
        noGpu: '未检测到显卡', loading: '加载中…',
        connectionError: '连接错误', updated: '更新于',
      },
    }

    // Order decides the chip order; `percent` pulls the compact figure the
    // collapsed bar shows for each group.
    const GROUPS = [
      { id: 'cpu', key: 'cpu', field: 'cpu', percent: d => d.usage },
      { id: 'memory', key: 'memory', field: 'memory', percent: d => d.percent },
      { id: 'gpu', key: 'gpu', field: 'gpu', percent: d => (d && d.length ? d[0].utilization : null) },
      { id: 'disk', key: 'disk', field: 'disk', percent: d => d.percent },
      // Net has no percentage; the chip shows the primary NIC's up/down rates.
      { id: 'net', key: 'net', field: 'network', percent: () => null, text: d => (d ? `↓${bytes(d.rxBytesPerSec)} ↑${bytes(d.txBytesPerSec)}` : null) },
    ]
    const DEFAULT_VISIBLE = { cpu: true, memory: true, gpu: true, disk: true, net: true }

    function loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          return { open: parsed.open === true, visible: { ...DEFAULT_VISIBLE, ...(parsed.visible || {}) } }
        }
      } catch (e) {
        console.warn('[hardware-monitor] could not read saved state', e)
      }
      return { open: false, visible: { ...DEFAULT_VISIBLE } }
    }

    function bytes(v) {
      if (v === null || v === undefined || !Number.isFinite(v)) return '—'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let value = v
      let i = 0
      while (value >= 1024 && i < units.length - 1) {
        value /= 1024
        i += 1
      }
      return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
    }

    const rate = v => (v === null || v === undefined ? '—' : `${bytes(v)}/s`)
    const num = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Math.round(v)))
    const pct = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v)}%`)
    const pct1 = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}%`)
    const mhz = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v)} MHz`)
    const celsius = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v)}°C`)

    function toneFor(value) {
      if (value === null || value === undefined || !Number.isFinite(value)) return 'var(--dsw-alias-label-secondary)'
      if (value >= 90) return 'var(--dsw-alias-state-error-primary)'
      if (value >= 75) return 'var(--dsw-alias-state-warn-primary)'
      return 'var(--dsw-alias-label-primary)'
    }

    function Chip({ label, value, loading, active, onClick, innerRef }) {
      const tip = loading ? `${label}: …` : `${label}: ${value}`
      return h('button', {
        ref: innerRef,
        type: 'button',
        title: tip,
        'aria-label': tip,
        onClick,
        onMouseDown: e => e.preventDefault(),
        style: {
          display: 'inline-flex',
          alignItems: 'baseline',
          gap: '4px',
          padding: '3px 8px',
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: '6px',
          background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
          color: 'var(--dsw-alias-label-secondary)',
          font: 'inherit',
          fontSize: '11px',
          lineHeight: '16px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        },
      },
        h('span', null, label),
        h('span', { style: { color: toneFor(value.raw), fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, value.text),
      )
    }

    function DetailRow({ label, value, hint }) {
      return h('div', { className: 'hm-row' },
        h('span', { className: 'hm-row-label' }, label),
        h('span', { className: 'hm-row-value' }, value),
        hint ? h('span', { className: 'hm-row-hint' }, hint) : null,
      )
    }

    function HardwareMonitor({ t }) {
      const initial = useRef(null)
      if (initial.current === null) initial.current = loadState()

      const [open, setOpen] = useState(initial.current.open)
      const [visible, setVisible] = useState(initial.current.visible)
      const [snapshot, setSnapshot] = useState(null)
      const [loaded, setLoaded] = useState(false)
      const [error, setError] = useState(null)
      const [updatedAt, setUpdatedAt] = useState(null)
      const [anchor, setAnchor] = useState(null)

      const rootRef = useRef(null)
      const triggerRef = useRef(null)

      useEffect(() => {
        const controller = new AbortController()
        let inFlight = false

        const poll = async () => {
          if (inFlight) return
          inFlight = true
          try {
            const response = await fetch(SNAPSHOT_URL, { cache: 'no-store', signal: controller.signal })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const data = await response.json()
            setSnapshot(data)
            setLoaded(true)
            setUpdatedAt(new Date())
            setError(null)
          } catch (e) {
            if (e.name !== 'AbortError') {
              setError(String(e && e.message ? e.message : e))
              setUpdatedAt(null)
            }
          } finally {
            inFlight = false
          }
        }

        poll()
        const timer = setInterval(poll, 2000)
        return () => {
          controller.abort()
          clearInterval(timer)
        }
      }, [])

      useEffect(() => {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ open, visible }))
        } catch (e) {
          console.warn('[hardware-monitor] could not save state', e)
        }
      }, [open, visible])

      // The session header clips overflow, so the expanded panel renders
      // position: fixed and follows the trigger's viewport rect.
      useEffect(() => {
        if (!open) return undefined
        const place = () => {
          const rect = triggerRef.current?.getBoundingClientRect()
          if (rect) setAnchor({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) })
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open])

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      // Read by the group's snapshot field (the UI id differs for net/network).
      const dataOf = (group) => {
        if (!loaded) return undefined
        if (!snapshot) return null
        return snapshot[group.field ?? group.id]
      }

      const chips = GROUPS.filter(group => visible[group.id] !== false)

      const bar = h('div', {
        ref: rootRef,
        className: 'hm-bar',
        style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'nowrap' },
      },
        ...chips.map((group, index) => {
          const data = dataOf(group)
          const raw = data === undefined || data === null ? null : group.percent(data)
          const custom = group.text && data ? group.text(data) : null
          return h(Chip, {
            key: group.id,
            label: t(group.key),
            value: custom ? { text: custom, raw: null } : { text: pct(raw), raw },
            loading: data === undefined,
            active: open,
            innerRef: index === 0 ? triggerRef : undefined,
            onClick: () => setOpen(v => !v),
          })
        }),
        error
          ? h('span', {
            title: `${t('connectionError')}: ${error}`,
            style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '11px', fontWeight: 600 },
          }, '!')
          : null,
        h('button', {
          type: 'button',
          title: open ? t('collapse') : t('expand'),
          'aria-label': open ? t('collapse') : t('expand'),
          'aria-expanded': open,
          onClick: () => setOpen(v => !v),
          style: {
            border: 'none',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            cursor: 'pointer',
            fontSize: '11px',
            padding: '2px 2px',
            lineHeight: 1,
          },
        }, open ? '▴' : '▾'),
      )

      if (!open || anchor === null) return bar

      const byField = (field) => dataOf({ id: field, field })
      const cpu = byField('cpu')
      const mem = byField('memory')
      const gpu = byField('gpu')
      const disk = byField('disk')
      const net = byField('network')

      const panel = h('div', {
        className: 'hm-panel',
        role: 'dialog',
        'aria-label': t('title'),
        style: { position: 'fixed', top: `${anchor.top}px`, right: `${anchor.right}px`, zIndex: 60 },
      },
        h('div', { className: 'hm-head' },
          h('strong', null, t('title')),
          h('button', {
            type: 'button',
            title: t('choose'),
            'aria-label': t('choose'),
            onClick: () => {
              const anyHidden = GROUPS.some(group => visible[group.id] === false)
              setVisible(anyHidden ? { ...DEFAULT_VISIBLE } : { cpu: true, memory: true, gpu: false, disk: false, net: false })
            },
            style: { border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', fontSize: '12px', padding: 0 },
          }, '⚙'),
        ),
        visible.cpu !== false && cpu ? h('section', { className: 'hm-section' },
          h('h4', { className: 'hm-section-title' }, t('cpu')),
          h(DetailRow, { label: t('usage'), value: pct1(cpu.usage) }),
          h(DetailRow, { label: t('freq'), value: mhz(cpu.freqMhz) }),
          h(DetailRow, { label: t('temp'), value: celsius(cpu.tempCelsius) }),
          h(DetailRow, { label: t('load'), value: cpu.load ? cpu.load.join(' / ') : '—' }),
          h(DetailRow, { label: t('cores'), value: num(cpu.cores) }),
          cpu.model ? h('div', { className: 'hm-subtle' }, cpu.model) : null,
        ) : null,
        visible.memory !== false && mem ? h('section', { className: 'hm-section' },
          h('h4', { className: 'hm-section-title' }, t('memory')),
          h(DetailRow, { label: t('usage'), value: pct1(mem.percent) }),
          h(DetailRow, { label: t('used'), value: `${bytes(mem.used)} ${t('of')} ${bytes(mem.total)}` }),
          h(DetailRow, { label: t('available'), value: bytes(mem.available) }),
        ) : null,
        visible.gpu !== false ? h('section', { className: 'hm-section' },
          h('h4', { className: 'hm-section-title' }, t('gpu')),
          gpu === undefined
            ? h('div', { className: 'hm-subtle' }, t('loading'))
            : !gpu || gpu.length === 0
              ? h('div', { className: 'hm-subtle' }, t('noGpu'))
              : gpu.map((device, index) => h('div', { key: index, className: 'hm-device' },
                h('div', { className: 'hm-subtle', title: device.name }, device.name),
                h(DetailRow, { label: t('utilization'), value: pct1(device.utilization) }),
                h(DetailRow, {
                  label: t('freq'),
                  value: mhz(device.freqMhz),
                  hint: device.freqMaxMhz ? `/ ${mhz(device.freqMaxMhz)}` : null,
                }),
                h(DetailRow, { label: t('temp'), value: celsius(device.temperature) }),
                h(DetailRow, {
                  label: t('vram'),
                  value: device.memoryTotal
                    ? `${bytes(device.memoryUsed)} ${t('of')} ${bytes(device.memoryTotal)}`
                    : t('vramShared'),
                }),
              )),
        ) : null,
        visible.disk !== false && disk ? h('section', { className: 'hm-section' },
          h('h4', { className: 'hm-section-title' }, t('disk')),
          h(DetailRow, { label: t('usage'), value: pct1(disk.percent) }),
          h(DetailRow, { label: t('used'), value: `${bytes(disk.used)} ${t('of')} ${bytes(disk.total)}` }),
          h(DetailRow, { label: t('free'), value: bytes(disk.free) }),
          disk.path ? h('div', { className: 'hm-subtle', title: disk.path }, disk.path) : null,
        ) : null,
        visible.net !== false && net ? h('section', { className: 'hm-section' },
          h('h4', { className: 'hm-section-title' }, t('net')),
          h(DetailRow, { label: t('download'), value: rate(net.rxBytesPerSec) }),
          h(DetailRow, { label: t('upload'), value: rate(net.txBytesPerSec) }),
          h(DetailRow, {
            label: t('total'),
            value: net.primary
              ? `↓ ${bytes(net.primaryRxBytes)}  ↑ ${bytes(net.primaryTxBytes)}`
              : `↓ ${bytes(net.rxBytes)}  ↑ ${bytes(net.txBytes)}`,
          }),
          net.primaryAddress || net.primary
            ? h('div', { className: 'hm-subtle' }, [net.primary, net.primaryAddress].filter(Boolean).join(' · '))
            : null,
        ) : null,
        h('div', { className: 'hm-foot' },
          error
            ? `${t('connectionError')}: ${error}`
            : updatedAt
              ? `${t('updated')} ${updatedAt.toLocaleTimeString()}`
              : t('loading'),
        ),
      )

      return h(React.Fragment, null, bar, panel)
    }

    const css = `
      .hm-bar { line-height: 1; }
      .hm-panel {
        width: 252px;
        max-height: min(62vh, 540px);
        overflow-y: auto;
        padding: 10px 12px;
        background: var(--dsw-alias-bg-overlay);
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
        color: var(--dsw-alias-label-primary);
        font-size: 12px;
        line-height: 1.45;
        text-align: left;
      }
      .hm-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 6px;
        margin-bottom: 6px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
      }
      .hm-section { margin-bottom: 10px; }
      .hm-section:last-of-type { margin-bottom: 4px; }
      .hm-section-title {
        margin: 0 0 4px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--dsw-alias-label-secondary);
      }
      .hm-row { display: flex; align-items: baseline; gap: 6px; padding: 1px 0; }
      .hm-row-label { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); }
      .hm-row-value { flex: 1 1 auto; text-align: right; font-variant-numeric: tabular-nums; }
      .hm-row-hint { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .hm-subtle {
        margin-top: 2px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .hm-device { margin-bottom: 6px; }
      .hm-device:last-child { margin-bottom: 0; }
      .hm-foot {
        padding-top: 6px;
        border-top: 1px solid var(--dsw-alias-border-l1);
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        text-align: right;
      }
    `

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const disposeLocale = ctx.locale.register(NS, { en: DICT.en, zh: DICT.zh })
        const t = ctx.locale.bind(NS)
        const View = () => h(React.Fragment, null, h('style', null, css), h(HardwareMonitor, { t }))
        const disposeSlot = ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'hardware-monitor',
          // Far left of the header utility cluster: the shipped and installed
          // occupants use -5, 10 and 20, so a lower number always sorts first.
          order: -1000,
        }, View))
        ctx.effect(() => () => {
          disposeSlot()
          disposeLocale()
        }, 'hardware-monitor: cleanup')
      },
    }
  },
})

# Hardware monitor for DeepSeek Harness

Live host hardware metrics in the DeepSeek Harness header — CPU, memory, GPU, disk and network — as a compact always-visible bar that expands into a detail panel.

![The compact metric bar and its expanded detail panel](docs/preview.svg)

## What it shows

| Metric | Compact bar | Detail panel |
|---|---|---|
| CPU | usage % | usage, frequency, temperature, load average, cores, model |
| Memory | usage % | used / total, available |
| GPU | usage % | model, usage, frequency, temperature, VRAM |
| Disk | usage % | used / total, free, mount point |
| Network | ↓ up / ↓ down rate | rates, cumulative totals, primary interface and address |

The compact bar sits at the far left of the session header utilities. Click any chip or the chevron to open the detail panel; click outside it or press `Escape` to close.

Values are colour-coded: below 75% uses the theme's primary label colour, 75–90% the warning colour, 90% and above the error colour.

Collapsed/expanded state and which metrics are shown persist in browser local storage.

## How the data is collected

The Host half reads Linux system interfaces directly and does not send anything off the machine.

- **CPU** — `/proc/stat` for usage, `/sys/devices/system/cpu/*/cpufreq/scaling_cur_freq` (falling back to `/proc/cpuinfo`) for frequency, and the `coretemp` hwmon node (falling back to `/sys/class/thermal`) for temperature.
- **Memory** — `/proc/meminfo`, preferring `MemAvailable`.
- **Disk** — `statfs` on the filesystem holding the current working directory, so the reading reflects the volume DSH actually runs on.
- **Network** — `/proc/net/dev`, reported for the interface carrying the default route (falling back to the busiest non-virtual interface). Rates are differenced against the previous sample of the same interface.
- **GPU** — `nvidia-smi` when present. Otherwise DRM sysfs (`/sys/class/drm/card*/device`) plus `lspci` for a human-readable model name, and the driver's hwmon node for temperature.

### GPU load on integrated graphics

Intel's `i915` driver exposes no `gpu_busy_percent` node, so there is no true utilisation counter to read. In that case the figure is **estimated from the clock duty cycle**: how far `gt_act_freq_mhz` (the live activity clock, near zero while the GPU is parked) sits between idle and `gt_max_freq_mhz`.

This distinguishes idle from busy, but it is an approximation and does not match a real utilisation percentage — a lightly-loaded GPU may still report a low figure because its clock stays low. Where a driver does provide `gpu_busy_percent`, that real value is used instead.

VRAM is reported as "shared with system" on integrated GPUs, which have no dedicated framebuffer memory to measure.

## Requirements

- DeepSeek Harness with a `web` profile.
- Linux for the full set of metrics. On other platforms the plugin falls back to Node's `os` module, and GPU/frequency/temperature readings may be unavailable.
- No elevated privileges are required. Everything is read from world-readable `/proc` and `/sys` nodes.

## Install

```sh
dsh plugin add @garyliug/dsh-hardware-monitor
```

Or install it from a local checkout:

```sh
dsh plugin add /path/to/dsh-hardware-monitor
```

After installing, enable it in **Plugins** if it is not already on, then reload the page.

## Configuration

None. The plugin exposes a single read-only JSON endpoint and one header widget. It registers no tools and adds nothing to the model's prompt.

## Endpoint

The Host half serves one route:

```
GET /api/local/hardware-monitor/snapshot
```

It returns a JSON snapshot with `cpu`, `memory`, `disk`, `network` and `gpu` sections. CPU and network deltas are derived from the previous request, so the first response after activation reports `null` rates; the second one, two seconds later, carries real values.

Under a profile with authentication enabled, `/api/*` routes require a session — the browser supplies it automatically, but an unauthenticated `curl` receives `401`.

## Privacy

All readings come from local kernel interfaces. The plugin makes no network requests, sends no telemetry, and writes no files. UI preferences live only in your browser's local storage.

## Changelog

### 1.0.1

- Fix CPU usage staying at a constant value: `/proc/stat` was read from its last
  newline, which is an empty line, so the aggregate `cpu` row was never parsed and
  the incremental calculation never ran. Usage now tracks real load.
- Skip a CPU sample taken less than 500 ms after the previous one, so two browser
  tabs polling the route cannot difference near-zero jiffies into a noisy figure.

### 1.0.0

- Initial release.

## License

MIT

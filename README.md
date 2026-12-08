# @sarendipitee/screencast-director

Playwright + FFmpeg screencast director for smooth, human-paced product demos.

## Features

- **Natural hand motion** — Fitts's Law cubic-bezier easing (`0.2, 0.8, 0.2, 1`) with a subtle perpendicular hand arc, pre-click settle (`120ms`), press-and-hold (`90ms`), and an in-page SVG pointer overlay with click rings (zero drift vs. hover states/tooltips).
- **Mandatory pacing** — Shared `DEFAULT_PACE` constants (`afterNavigation`, `read`, `pointerTravel`, `afterChange`, `scroll`, `afterScroll`, `zoomEase`, `payoff`, `loopReturn`, `loopCrossfade`, `typingCps`) with content-aware `read(chars)` and deterministic keystroke jitter.
- **Stateful clamped zooms** — `zoomTo(target)` / `zoomOut()` rendered in a single FFmpeg `zoompan` pass from DPR-2 CDP captures so DOM layouts and pointer coordinates are never distorted.
- **Editorial clock omissions** — `timeline.omitWhile(reason, fn)` freezes both CDP frame capture and camera keyframe timestamps during async setup/loading so real backend latency disappears cleanly.
- **Seamless loops** — Hidden pointer on frame 0 / poster, `director.finish()` returns camera + pointer to frame 0 and fades out, and FFmpeg crossfades the tail into frame 0.
- **Context-preserving stills** — `captureStill()` with `overscan()` clamping (`1.35x` default) so surrounding UI stays visible.

## Requirements

- Node.js `>= 20`
- `playwright` (peer dependency)
- `ffmpeg` and `ffprobe` on `PATH`

## Install

```bash
pnpm add -D @sarendipitee/screencast-director playwright
```

## Usage

```ts
import {DEFAULT_PACE, captureStill, recordScreencast} from '@sarendipitee/screencast-director'

const result = await recordScreencast(
	page,
	{
		outputDir: 'out/demos',
		name: 'live-trading-full',
		outputWidth: 1920,
		fps: 30,
		formats: ['mp4', 'webm', 'poster'],
		pace: {...DEFAULT_PACE},
	},
	async (director, timeline) => {
		await director.ready()

		await timeline.omitWhile('load-data', async () => {
			await page.waitForSelector('[data-ready="true"]')
		})

		await director.read(80)
		await director.click(page.getByRole('tab', {name: 'Positions'}))
		await director.zoomTo(page.getByTestId('positions-table'), {fill: 0.6, maxScale: 1.35})
		await director.read(140)
		await director.scroll(page.getByTestId('positions-table'), 360)
		await director.zoomOut()
		await director.finish()
	},
)

// Context-preserving still (overscanned to <= 1.35x)
await captureStill(page, {
	outputPath: 'out/demos/positions.webp',
	focus: page.getByTestId('positions-table'),
})
```

## License

MIT

import type {Locator, Page} from 'playwright'
import {createCamera, type Camera} from './camera.js'
import {jitter, naturalEase} from './easing.js'
import {resolvePace, type PaceConfig} from './pacing.js'
import {
	installPointerOverlay,
	POINTER_ELEMENT_ID,
	setPointerVisible,
	type PointerOverlayOptions,
} from './pointer.js'
import type {RecordingMarker, RecordingTimeline} from './timeline.js'

export interface Point {
	x: number
	y: number
}

export interface Region {
	x: number
	y: number
	width: number
	height: number
}

export interface DirectorOptions {
	/** Camera track for recording `zoomTo` / `zoomOut` shots. */
	camera?: Camera
	/** Shared editorial timeline for `omitWhile` and `mark`. */
	timeline?: RecordingTimeline
	/** Per-project pacing overrides merged onto `DEFAULT_PACE`. */
	pace?: Partial<PaceConfig>
	/** Pointer SVG / ring appearance overrides. */
	pointer?: PointerOverlayOptions
	/** Opening & closing pointer rest position (default: `{x: 240, y: 180}`). */
	startPoint?: Point
}

export interface ClickOptions {
	/** Hold after clicking (defaults to `pace.afterChange`). */
	after?: number
	/** Pre-click settle pause after pointer lands (default: `120` ms). */
	preSettleMs?: number
	/** Pointer press hold duration while scaled down (default: `90` ms). */
	pressMs?: number
}

export interface ScrollOptions {
	/** Scroll animation duration in ms (minimum 1000ms, default: `pace.scroll`). */
	ms?: number
	/** Hold after scroll lands (default: `pace.afterScroll`). */
	after?: number
	/** Optional CSS selector for an explicit scrollable container ancestor. */
	containerSelector?: string
}

export interface ZoomOptions {
	/** Fraction of the frame the target should fill (default: `0.6`). */
	fill?: number
	/** Maximum zoom factor (default: `1.35` so surrounding app stays visible). */
	maxScale?: number
	/** Camera ease duration in ms (default: `pace.zoomEase`). */
	ms?: number
}

export interface Director {
	/** Resolved pacing constants for this session. */
	readonly pace: Readonly<PaceConfig>
	/** Camera instance receiving zoom keyframes. */
	readonly camera: Camera
	/** Optional shared editorial timeline. */
	readonly timeline?: RecordingTimeline
	/** Installs pointer overlay and parks hidden pointer at startPoint. Pass `{holdAfter: true}` to also hold `pace.afterNavigation`. */
	ready(options?: {holdAfter?: boolean}): Promise<void>
	/** Pauses for `ms` milliseconds. */
	hold(ms: number): Promise<void>
	/** Holds for viewing time scaled to text length (~15 chars/sec, clamped to `[pace.read, 4500]`). */
	read(chars?: number): Promise<void>
	/** Moves the pointer to a `Locator` or `Point` along a Fitts's Law arc. */
	moveTo(target: Locator | Point, ms?: number): Promise<void>
	/** Moves to `target` and holds so hover tooltips or highlights register. */
	hover(target: Locator, holdMs?: number): Promise<void>
	/** Moves to `target`, verifies it is enabled, pre-settles, clicks with press scale + ring, and holds. */
	click(target: Locator, options?: ClickOptions): Promise<void>
	/** Types text with deterministic per-keystroke jitter around `pace.typingCps`. */
	type(text: string): Promise<void>
	/** Smoothly scrolls the nearest scrollable ancestor (or `window` if `target` is `null`) with quintic easing. */
	scroll(target: Locator | null, deltaY: number, options?: ScrollOptions): Promise<void>
	/** Pushes the camera in on a `Locator` or `Region`, centered and clamped to frame edges. */
	zoomTo(target: Locator | Region, options?: ZoomOptions): Promise<void>
	/** Returns the camera to full-frame (`scale: 1`). */
	zoomOut(ms?: number): Promise<void>
	/** Zooms out if needed, returns pointer to startPoint, fades pointer out, and settles for loop close. */
	finish(): Promise<void>
	/** Removes an awaited loading/setup block from the editorial timeline (no-op wrapper if no timeline). */
	omitWhile<Result>(reason: string, work: () => Promise<Result>): Promise<Result>
	/** Records a named beat on the editorial timeline (returns `undefined` if no timeline). */
	mark(name: string, data?: Record<string, unknown>): RecordingMarker | undefined
}

function isLocator(value: Locator | Point | Region): value is Locator {
	return 'boundingBox' in value && typeof value.boundingBox === 'function'
}

/**
 * Creates a scripted camera operator and hand for a Playwright `Page`.
 * Every beat is explicit: `read`/`hold` for viewing time, `moveTo`/`click`/`hover`
 * with Fitts's Law pointer travel, `zoomTo`/`zoomOut` for clamped FFmpeg zooms,
 * `scroll` for quintic-eased scrolling, and `finish` for a clean loop return.
 */
export function createDirector(page: Page, options: DirectorOptions = {}): Director {
	const pace = resolvePace(options.pace)
	const camera = options.camera ?? createCamera(options.timeline)
	const timeline = options.timeline
	const startPoint: Point = options.startPoint ?? {x: 240, y: 180}

	let position: Point = {...startPoint}
	let visible = false
	let zoomed = false
	let typed = 0

	const hold = (ms: number) => page.waitForTimeout(ms)

	const ensureVisible = async (next: boolean) => {
		if (visible === next) return
		visible = next
		await setPointerVisible(page, next)
	}

	const travel = async (target: Point, ms = pace.pointerTravel) => {
		await ensureVisible(true)
		const from = position
		const dist = Math.hypot(target.x - from.x, target.y - from.y)
		// Hands move in a slight perpendicular arc, not a ruler-straight line.
		const bow = Math.min(36, dist * 0.05)
		const nx = dist ? -(target.y - from.y) / dist : 0
		const ny = dist ? (target.x - from.x) / dist : 0
		const steps = Math.max(6, Math.round(ms / 33)) // ~30Hz updates
		const t0 = Date.now()

		for (let i = 1; i <= steps; i++) {
			const wait = t0 + (i * ms) / steps - Date.now()
			if (wait > 0) await hold(wait)
			const t = i / steps
			const e = naturalEase(t)
			const arc = Math.sin(Math.PI * e) * bow
			await page.mouse.move(
				from.x + (target.x - from.x) * e + nx * arc,
				from.y + (target.y - from.y) * e + ny * arc,
			)
		}
		position = target
	}

	const centerOf = async (target: Locator): Promise<Point> => {
		await target.waitFor({state: 'visible'})
		const box = await target.boundingBox()
		if (!box) throw new Error('Target has no visible bounds')
		return {x: box.x + box.width / 2, y: box.y + box.height / 2}
	}

	const assertEnabled = async (target: Locator): Promise<void> => {
		const isDisabled = await target.evaluate(el => {
			const check = (node: Element | null): boolean => {
				if (!node) return false
				if (node.hasAttribute('disabled')) return true
				if (node.getAttribute('aria-disabled') === 'true') return true
				if (node.hasAttribute('data-disabled') && node.getAttribute('data-disabled') !== 'false') {
					return true
				}
				return false
			}
			let cur: Element | null = el
			while (cur) {
				if (check(cur)) return true
				cur = cur.parentElement
			}
			return false
		})
		if (isDisabled) {
			throw new Error('Cannot click a disabled element')
		}
	}

	return {
		pace,
		camera,
		timeline,
		async ready(readyOpts = {}) {
			await installPointerOverlay(page, options.pointer)
			await page.mouse.move(startPoint.x, startPoint.y)
			position = {...startPoint}
			const attached = await page.evaluate(id => Boolean(document.getElementById(id)), POINTER_ELEMENT_ID)
			if (!attached) {
				throw new Error('Pointer overlay failed to mount')
			}
			if (readyOpts.holdAfter) {
				await hold(pace.afterNavigation)
			}
		},
		hold,
		read(chars = 0) {
			return hold(Math.min(4500, Math.max(pace.read, (chars / 15) * 1000)))
		},
		async moveTo(target, ms) {
			await travel(isLocator(target) ? await centerOf(target) : target, ms)
		},
		async hover(target, holdMs = pace.payoff) {
			await travel(await centerOf(target))
			await hold(holdMs)
		},
		async click(target, clickOpts = {}) {
			const {after = pace.afterChange, preSettleMs = 120, pressMs = 90} = clickOpts
			const point = await centerOf(target)
			await assertEnabled(target)
			await travel(point)
			await hold(preSettleMs)
			await page.mouse.down()
			await hold(pressMs)
			await page.mouse.up()
			await hold(after)
		},
		async type(text) {
			for (const ch of text) {
				await page.keyboard.type(ch)
				typed += 1
				const base = 1000 / pace.typingCps
				await hold(base * (0.6 + jitter(typed) * 0.8) + (ch === ' ' ? 40 : 0))
			}
		},
		async scroll(target, deltaY, scrollOpts = {}) {
			const {ms = pace.scroll, after = pace.afterScroll, containerSelector} = scrollOpts
			if (ms < 1000) {
				throw new Error(`Smooth scroll duration must be >= 1000ms (received ${ms}ms)`)
			}

			if (target === null) {
				await page.evaluate(
					({dy, duration}) =>
						new Promise<void>(resolve => {
							const from = window.scrollY
							const t0 = performance.now()
							const ease = (t: number) =>
								t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2
							const step = (now: number) => {
								const t = Math.min(1, (now - t0) / duration)
								window.scrollTo(0, from + dy * ease(t))
								if (t < 1) requestAnimationFrame(step)
								else resolve()
							}
							requestAnimationFrame(step)
						}),
					{dy: deltaY, duration: ms},
				)
			} else {
				await target.evaluate(
					(el, {dy, duration, selector}) =>
						new Promise<void>(resolve => {
							const findScrollable = (start: Element): HTMLElement | null => {
								if (selector) {
									const match = start.closest(selector)
									if (match instanceof HTMLElement) return match
								}
								let cur: HTMLElement | null = start instanceof HTMLElement ? start : start.parentElement
								while (cur) {
									const style = getComputedStyle(cur)
									const overflowY = style.overflowY
									if (
										(overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
										cur.scrollHeight > cur.clientHeight
									) {
										return cur
									}
									cur = cur.parentElement
								}
								return null
							}

							const container = findScrollable(el)
							const from = container ? container.scrollTop : window.scrollY
							const t0 = performance.now()
							const ease = (t: number) =>
								t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2
							const step = (now: number) => {
								const t = Math.min(1, (now - t0) / duration)
								const nextY = from + dy * ease(t)
								if (container) container.scrollTop = nextY
								else window.scrollTo(0, nextY)
								if (t < 1) requestAnimationFrame(step)
								else resolve()
							}
							requestAnimationFrame(step)
						}),
					{dy: deltaY, duration: ms, selector: containerSelector},
				)
			}

			await hold(after)
		},
		async zoomTo(target, zoomOpts = {}) {
			const {fill = 0.6, maxScale = 1.35, ms = pace.zoomEase} = zoomOpts
			let box: Region | null
			if (isLocator(target)) {
				await target.waitFor({state: 'visible'})
				box = await target.boundingBox()
			} else {
				box = target
			}
			const viewport = page.viewportSize()
			if (!box || !viewport) {
				throw new Error('Zoom target has no visible bounds or page has no viewport')
			}

			const scale = Math.max(
				1,
				Math.min(maxScale, (viewport.width * fill) / box.width, (viewport.height * fill) / box.height),
			)
			const half = 1 / (2 * scale)
			const clamp = (v: number) => Math.min(1 - half, Math.max(half, v))
			const cx = clamp((box.x + box.width / 2) / viewport.width)
			const cy = clamp((box.y + box.height / 2) / viewport.height)

			camera.record({ms, scale, cx, cy})
			zoomed = scale > 1
			await hold(ms)
		},
		async zoomOut(ms = pace.zoomEase) {
			camera.record({ms, scale: 1, cx: 0.5, cy: 0.5})
			zoomed = false
			await hold(ms)
		},
		async finish() {
			if (zoomed) await this.zoomOut(pace.loopReturn)
			await travel(startPoint, pace.loopReturn)
			await ensureVisible(false)
			await hold(300)
		},
		omitWhile(reason, work) {
			return timeline ? timeline.omitWhile(reason, work) : work()
		},
		mark(name, data) {
			return timeline?.mark(name, data)
		},
	}
}

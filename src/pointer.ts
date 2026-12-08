import type {Page} from 'playwright'

export const POINTER_ELEMENT_ID = 'screencast-director-pointer'

export interface PointerOverlayOptions {
	/** Custom SVG markup inside the 24x24 viewBox. */
	svgInnerHtml?: string
	/** Click ring RGB tuple, e.g. `"59 130 246"` or `"255 180 162"`. */
	ringRgb?: string
	/** Pointer width/height in CSS pixels (default: `22`). */
	sizePx?: number
}

const DEFAULT_POINTER_INNER_HTML =
	'<path d="M4 2.5L4 19.5L8.5 15.2L11.8 21.5L14.2 20.3L10.9 14L17 14Z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>'

/**
 * Installs an in-page SVG pointer overlay driven by real `pointermove`, `pointerdown`,
 * and `pointerup` events. Because it lives inside the DOM, pointer position, hover states,
 * tooltips, and click rings are captured in the exact same CDP frame with zero drift.
 *
 * Starts hidden (`opacity: 0`) so frame 0 / poster has no stray pointer.
 */
export async function installPointerOverlay(
	page: Page,
	options: PointerOverlayOptions = {},
): Promise<void> {
	const innerHtml = options.svgInnerHtml ?? DEFAULT_POINTER_INNER_HTML
	const ringRgb = options.ringRgb ?? '255 180 162'
	const sizePx = options.sizePx ?? 22

	const mountOverlay = ({
		id,
		svgHtml,
		rgb,
		size,
	}: {
		id: string
		svgHtml: string
		rgb: string
		size: number
	}) => {
		const mount = () => {
			if (!document.documentElement || document.getElementById(id)) return
			const pointer = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
			pointer.id = id
			pointer.setAttribute('viewBox', '0 0 24 24')
			pointer.style.cssText =
				`position:fixed;left:0;top:0;width:${size}px;height:${size}px;z-index:2147483647;` +
				'pointer-events:none;translate:-100px -100px;transform-origin:4.5px 2.5px;' +
				'filter:drop-shadow(0 2px 3px rgb(0 0 0 / 0.45));opacity:0;' +
				'transition:scale 120ms ease-out,opacity 180ms ease-out'
			pointer.innerHTML = svgHtml
			document.documentElement.append(pointer)

			const move = (e: PointerEvent) => {
				pointer.style.translate = `${e.clientX - 4.5}px ${e.clientY - 2.5}px`
			}
			const down = (e: PointerEvent) => {
				pointer.style.scale = '0.86'
				const ring = document.createElement('div')
				ring.style.cssText =
					`position:fixed;left:${e.clientX}px;top:${e.clientY}px;width:36px;height:36px;` +
					'margin:-18px 0 0 -18px;border-radius:50%;z-index:2147483646;pointer-events:none;' +
					`border:2px solid rgb(${rgb} / 0.9);background:rgb(${rgb} / 0.18)`
				document.documentElement.append(ring)
				void ring
					.animate(
						[
							{scale: '0.4', opacity: 1},
							{scale: '1.7', opacity: 0},
						],
						{duration: 520, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards'},
					)
					.finished.then(() => ring.remove())
			}
			const up = () => {
				pointer.style.scale = '1'
			}

			document.addEventListener('pointermove', move, {capture: true, passive: true})
			document.addEventListener('pointerdown', down, {capture: true, passive: true})
			document.addEventListener('pointerup', up, {capture: true, passive: true})
		}

		if (document.readyState === 'loading') {
			document.addEventListener('DOMContentLoaded', mount, {once: true})
		} else {
			mount()
		}
	}

	const payload = {id: POINTER_ELEMENT_ID, svgHtml: innerHtml, rgb: ringRgb, size: sizePx}
	await page.addInitScript(mountOverlay, payload)
	await page.evaluate(mountOverlay, payload)
}

/** Shows or hides the in-page pointer overlay (smooth 180ms opacity fade). */
export async function setPointerVisible(page: Page, visible: boolean): Promise<void> {
	await page.evaluate(
		({id, v}) => {
			const el = document.getElementById(id)
			if (el) el.style.opacity = v ? '1' : '0'
		},
		{id: POINTER_ELEMENT_ID, v: visible},
	)
}

import {describe, expect, it} from 'vitest'
import {
	createCamera,
	createRecordingTimeline,
	DEFAULT_PACE,
	jitter,
	naturalEase,
	overscan,
	resolvePace,
	shotExpression,
} from '../src/index.js'

describe('easing', () => {
	it('naturalEase starts at 0, ends at 1, and accelerates early (Fitts Law)', () => {
		expect(naturalEase(0)).toBe(0)
		expect(naturalEase(1)).toBe(1)
		expect(naturalEase(-0.5)).toBe(0)
		expect(naturalEase(1.5)).toBe(1)
		// Fast initial flick: well past 0.5 at t=0.5
		expect(naturalEase(0.5)).toBeGreaterThan(0.75)
		expect(naturalEase(0.25)).toBeLessThan(naturalEase(0.5))
		expect(naturalEase(0.5)).toBeLessThan(naturalEase(0.75))
	})

	it('jitter is deterministic and in [0, 1)', () => {
		for (let i = 1; i <= 20; i++) {
			const v = jitter(i)
			expect(v).toBeGreaterThanOrEqual(0)
			expect(v).toBeLessThan(1)
			expect(jitter(i)).toBe(v)
		}
	})
})

describe('pacing', () => {
	it('resolvePace returns DEFAULT_PACE when no overrides are given', () => {
		expect(resolvePace()).toBe(DEFAULT_PACE)
		expect(resolvePace({read: 2000})).toEqual({...DEFAULT_PACE, read: 2000})
	})
})

describe('timeline', () => {
	it('freezes editorial time during omitWhile and records omissions + markers', async () => {
		let now = 1000
		const timeline = createRecordingTimeline({clock: () => now})

		expect(timeline.elapsedMs()).toBe(0)
		now += 500
		expect(timeline.elapsedMs()).toBe(500)
		timeline.mark('before-load')

		const result = await timeline.omitWhile('seed-data', async () => {
			expect(timeline.isPaused()).toBe(true)
			now += 2500
			expect(timeline.elapsedMs()).toBe(500)
			return 'ok'
		})

		expect(result).toBe('ok')
		expect(timeline.isPaused()).toBe(false)
		expect(timeline.elapsedMs()).toBe(500)

		now += 300
		expect(timeline.elapsedMs()).toBe(800)
		timeline.mark('after-load', {rows: 12})

		expect(timeline.getOmissions()).toEqual([{reason: 'seed-data', atMs: 500, omittedMs: 2500}])
		expect(timeline.getMarkers()).toEqual([
			{name: 'before-load', atMs: 500},
			{name: 'after-load', atMs: 800, data: {rows: 12}},
		])
	})

	it('rejects overlapping omitWhile calls and restores clock on error', async () => {
		let now = 0
		const timeline = createRecordingTimeline({clock: () => now})

		await expect(
			timeline.omitWhile('outer', async () => {
				now += 100
				await timeline.omitWhile('inner', async () => {})
			}),
		).rejects.toThrow('Cannot overlap omitted recording intervals')

		expect(timeline.isPaused()).toBe(false)
		expect(timeline.elapsedMs()).toBe(0)
		expect(timeline.getOmissions()).toEqual([{reason: 'outer', atMs: 0, omittedMs: 100}])
	})
})

describe('camera', () => {
	it('records shots stamped on the shared editorial timeline', async () => {
		let now = 0
		const timeline = createRecordingTimeline({clock: () => now})
		const camera = createCamera(timeline)

		now = 2000
		camera.record({ms: 1000, scale: 1.3, cx: 0.6, cy: 0.4})

		await timeline.omitWhile('async-load', async () => {
			now += 5000
		})

		now += 1000
		camera.record({ms: 1000, scale: 1, cx: 0.5, cy: 0.5})

		const shots = camera.take()
		expect(shots).toEqual([
			{atSec: 2, ms: 1000, scale: 1.3, cx: 0.6, cy: 0.4},
			{atSec: 3, ms: 1000, scale: 1, cx: 0.5, cy: 0.5},
		])
		expect(camera.peek()).toEqual([])
	})

	it('builds valid FFmpeg shotExpression strings', () => {
		expect(shotExpression([], s => s.scale, 1)).toBe('1.00000')
		const expr = shotExpression(
			[{atSec: 2, ms: 1000, scale: 1.35, cx: 0.5, cy: 0.5}],
			s => s.scale,
			1,
			0,
		)
		expect(expr).toContain('if(lt(it,2.0000),1.00000')
		expect(expr).toContain('1.35000')
	})
})

describe('overscan', () => {
	it('clamps still crops to maxScale and keeps them inside viewport bounds', () => {
		const viewport = {width: 1280, height: 800}
		const tiny = {x: 10, y: 10, width: 100, height: 60}
		const crop = overscan(tiny, viewport, 1.35)

		expect(crop.x).toBe(0)
		expect(crop.y).toBe(0)
		expect(crop.width).toBe(Math.round(1280 / 1.35))
		expect(crop.height).toBe(Math.round(800 / 1.35))
	})

	it('returns full viewport when focus is already larger than overscan window', () => {
		const viewport = {width: 1280, height: 800}
		const full = overscan({x: 0, y: 0, width: 1280, height: 800}, viewport)
		expect(full).toEqual({x: 0, y: 0, width: 1280, height: 800})
	})
})

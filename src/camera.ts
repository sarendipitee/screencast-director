import type {RecordingTimeline} from './timeline.js'

/** One camera move from the previous framing to `scale` centered on `(cx, cy)` (viewport fractions). */
export interface Shot {
	/** Editorial clock timestamp in seconds when the move begins. */
	atSec: number
	/** Transition duration in milliseconds. */
	ms: number
	/** Target zoom factor (`1` = full frame). */
	scale: number
	/** Normalized horizontal center in [0, 1]. */
	cx: number
	/** Normalized vertical center in [0, 1]. */
	cy: number
}

export interface Camera {
	/** Records a camera shot stamped at the current editorial time (or an explicit `atSec`). */
	record(shot: Omit<Shot, 'atSec'> & {atSec?: number}): void
	/** Returns all recorded shots and clears the track. */
	take(): Shot[]
	/** Returns a shallow copy of recorded shots without clearing. */
	peek(): Shot[]
}

/**
 * Stateful camera keyframe track bound to a `RecordingTimeline`.
 * Camera moves are applied in a single FFmpeg `zoompan` pass so DOM layouts
 * and pointer coordinates are never distorted during capture.
 */
export function createCamera(timeline?: RecordingTimeline): Camera {
	const shots: Shot[] = []
	return {
		record(shot) {
			const atSec = shot.atSec ?? (timeline ? timeline.elapsedSec() : performance.now() / 1000)
			shots.push({
				atSec,
				ms: shot.ms,
				scale: shot.scale,
				cx: shot.cx,
				cy: shot.cy,
			})
		},
		take() {
			return shots.splice(0)
		},
		peek() {
			return shots.map(shot => ({...shot}))
		},
	}
}

/**
 * Builds an FFmpeg expression interpolating `pick(shot)` over time `it` (seconds)
 * with cubic in-out easing between consecutive camera shots.
 */
export function shotExpression(
	track: readonly Shot[],
	pick: (shot: Shot) => number,
	initial: number,
	originSec = 0,
): string {
	let expr = initial.toFixed(5)
	let from = initial
	for (const shot of track) {
		const t0 = Math.max(0, shot.atSec - originSec).toFixed(4)
		const d = Math.max(0.001, shot.ms / 1000).toFixed(4)
		const to = pick(shot)
		const u = `((it-${t0})/${d})`
		const ease = `if(lt(${u},0.5),4*pow(${u},3),1-pow(-2*${u}+2,3)/2)`
		expr = `if(lt(it,${t0}),${expr},if(lt(it,${(Number(t0) + Number(d)).toFixed(4)}),${from.toFixed(5)}+${(to - from).toFixed(5)}*${ease},${to.toFixed(5)}))`
		from = to
	}
	return expr
}

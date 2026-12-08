/** An editorial omission: its reason, retained-timeline position, and removed wall time (ms). */
export interface RecordingOmission {
	reason: string
	atMs: number
	omittedMs: number
}

/** A named editorial beat recorded on the retained timeline (ms). */
export interface RecordingMarker {
	name: string
	atMs: number
	data?: Record<string, unknown>
}

export interface RecordingTimelineOptions {
	/** Monotonic clock in milliseconds (defaults to `performance.now`). */
	clock?: () => number
	/** Optional hook invoked immediately after an `omitWhile` block resumes the clock. */
	onResume?: (omission: RecordingOmission) => Promise<void> | void
}

/**
 * Shared monotonic editorial clock for CDP frames, camera keyframes, and markers.
 * During `omitWhile`, the clock freezes so capture consumers discard frames and
 * camera timestamps stay synchronized without drift.
 */
export interface RecordingTimeline {
	readonly startTimeMs: number
	/** Current editorial timestamp in the clock's domain (ms). */
	nowMs(): number
	/** Elapsed editorial time since timeline creation (ms). */
	elapsedMs(): number
	/** Elapsed editorial time since timeline creation (seconds). */
	elapsedSec(): number
	/** True while inside an `omitWhile` interval. */
	isPaused(): boolean
	/** Returns a copy of all recorded omissions. */
	getOmissions(): RecordingOmission[]
	/** Records a named beat at the current editorial timestamp. */
	mark(name: string, data?: Record<string, unknown>): RecordingMarker
	/** Returns a copy of all recorded markers. */
	getMarkers(): RecordingMarker[]
	/**
	 * Removes an awaited preparation/loading operation from the shared timeline.
	 * Restores the clock in `finally` even if `work` rejects. Overlapping omissions throw.
	 */
	omitWhile<Result>(reason: string, work: () => Promise<Result>): Promise<Result>
}

export type RecordingControls = Pick<RecordingTimeline, 'omitWhile' | 'mark'>

/** Creates a monotonic editorial clock for a single recording session. */
export function createRecordingTimeline(options: RecordingTimelineOptions = {}): RecordingTimeline {
	const clock = options.clock ?? (() => performance.now())
	const startTimeMs = clock()
	const omissions: RecordingOmission[] = []
	const markers: RecordingMarker[] = []
	let omittedMs = 0
	let pausedAt: number | null = null

	const nowMs = () => (pausedAt ?? clock()) - omittedMs
	const elapsedMs = () => Math.max(0, nowMs() - startTimeMs)
	const elapsedSec = () => elapsedMs() / 1000

	return {
		startTimeMs,
		nowMs,
		elapsedMs,
		elapsedSec,
		isPaused: () => pausedAt !== null,
		getOmissions: () => omissions.map(omission => ({...omission})),
		mark(name, data) {
			const marker: RecordingMarker = data
				? {name, atMs: elapsedMs(), data: {...data}}
				: {name, atMs: elapsedMs()}
			markers.push(marker)
			return {...marker}
		},
		getMarkers: () => markers.map(m => (m.data ? {...m, data: {...m.data}} : {...m})),
		async omitWhile(reason, work) {
			if (pausedAt !== null) {
				throw new Error('Cannot overlap omitted recording intervals')
			}
			const atMs = elapsedMs()
			pausedAt = clock()
			let omission: RecordingOmission | null = null
			try {
				return await work()
			} finally {
				const duration = Math.max(0, clock() - pausedAt)
				omittedMs += duration
				omission = {reason, atMs, omittedMs: duration}
				omissions.push(omission)
				pausedAt = null
				if (options.onResume) {
					await options.onResume({...omission})
				}
			}
		},
	}
}

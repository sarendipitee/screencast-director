export {createCamera, shotExpression, type Camera, type Shot} from './camera.js'
export {
	captureStill,
	DEFAULT_MAX_STILL_ZOOM,
	overscan,
	recordScreencast,
	type OutputFormat,
	type ScreencastOptions,
	type ScreencastResult,
	type StillOptions,
	type StillResult,
} from './capture.js'
export {
	createDirector,
	type ClickOptions,
	type Director,
	type DirectorOptions,
	type Point,
	type Region,
	type ScrollOptions,
	type ZoomOptions,
} from './director.js'
export {jitter, naturalEase} from './easing.js'
export {probeDimensions, runFfmpeg, type MediaDimensions} from './ffmpeg.js'
export {DEFAULT_CLIP_BOUNDS_MS, DEFAULT_PACE, resolvePace, type PaceConfig} from './pacing.js'
export {
	installPointerOverlay,
	POINTER_ELEMENT_ID,
	setPointerVisible,
	type PointerOverlayOptions,
} from './pointer.js'
export {
	createRecordingTimeline,
	type RecordingControls,
	type RecordingMarker,
	type RecordingOmission,
	type RecordingTimeline,
	type RecordingTimelineOptions,
} from './timeline.js'

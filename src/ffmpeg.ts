import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const run = promisify(execFile)

export interface MediaDimensions {
	width: number
	height: number
}

/** Runs `ffmpeg` with `-hide_banner -loglevel error -y` and a generous stdout/stderr buffer. */
export async function runFfmpeg(args: string[]): Promise<void> {
	await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
		maxBuffer: 64 * 1024 * 1024,
	})
}

/** Probes pixel dimensions of a video or image file via `ffprobe`. */
export async function probeDimensions(filePath: string): Promise<MediaDimensions> {
	const {stdout} = await run('ffprobe', [
		'-v',
		'error',
		'-select_streams',
		'v:0',
		'-show_entries',
		'stream=width,height',
		'-of',
		'csv=p=0',
		filePath,
	])
	const [width, height] = stdout.trim().split(',').map(Number)
	if (!Number.isFinite(width) || !Number.isFinite(height)) {
		throw new Error(`Could not probe dimensions for ${filePath}: ${stdout}`)
	}
	return {width: width!, height: height!}
}

/**
 * Natural Fitts's Law hand-motion easing: cubic-bezier(0.2, 0.8, 0.2, 1).
 * Fast initial flick toward the target followed by a smooth, gradual landing.
 */
export function naturalEase(t: number): number {
	if (t <= 0) return 0
	if (t >= 1) return 1
	const [p1x, p1y, p2x, p2y] = [0.2, 0.8, 0.2, 1]
	let u = t
	for (let i = 0; i < 8; i++) {
		const x = 3 * (1 - u) ** 2 * u * p1x + 3 * (1 - u) * u ** 2 * p2x + u ** 3 - t
		const dx = 3 * (1 - u) ** 2 * p1x + 6 * (1 - u) * u * (p2x - p1x) + 3 * u ** 2 * (1 - p2x)
		if (Math.abs(dx) < 1e-6) break
		u -= x / dx
	}
	return 3 * (1 - u) ** 2 * u * p1y + 3 * (1 - u) * u ** 2 * p2y + u ** 3
}

/**
 * Small deterministic pseudo-random value in [0, 1) so repeated beats (typing,
 * holds) never feel metronomic while every recording remains reproducible.
 */
export function jitter(seed: number): number {
	const s = Math.sin(seed * 12.9898) * 43758.5453
	return s - Math.floor(s)
}

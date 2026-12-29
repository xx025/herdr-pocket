package dev.pocket.console

/** Pixel coordinates in the preview viewport. The source bitmap stays at its decoded size. */
internal class PreviewTransform(
    private val width: Int,
    private val height: Int,
    private val imageWidth: Int,
    private val imageHeight: Int
) {
    private val fit = minOf(width.toFloat() / imageWidth, height.toFloat() / imageHeight)
    private val maximum = maxOf(fit * 6f, 4f)
    var scale = fit
        private set
    var x = (width - imageWidth * fit) / 2f
        private set
    var y = (height - imageHeight * fit) / 2f
        private set
    val zoomed get() = scale > fit

    fun toggle(focusX: Float, focusY: Float) {
        // Get at least one display pixel per source pixel when reading long screenshots.
        val target = if (zoomed) fit else maxOf(1f, fit * 2.5f)
        zoomTo(target, focusX, focusY)
    }

    fun pinch(factor: Float, focusX: Float, focusY: Float) {
        if (factor.isFinite() && factor > 0f) zoomTo((scale * factor).coerceIn(fit, maximum), focusX, focusY)
    }

    private fun zoomTo(target: Float, focusX: Float, focusY: Float) {
        val ratio = target / scale
        scale = target
        pan((focusX - x) * (1f - ratio), (focusY - y) * (1f - ratio))
    }

    fun pan(dx: Float, dy: Float) {
        x = constrain(x + dx, width - imageWidth * scale)
        y = constrain(y + dy, height - imageHeight * scale)
    }

    private fun constrain(offset: Float, space: Float) =
        if (space >= 0f) space / 2f else offset.coerceIn(space, 0f)
}

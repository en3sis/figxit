#include "PlacementCore.h"
#include <math.h>

double figxitCellSize(double pixels, double scale, double estimate)
{
    if (pixels <= 0) return estimate;
    double scaled = pixels / scale;
    return fabs(scaled - estimate) <= fabs(pixels - estimate) ? scaled : pixels;
}

static double half(double length, double scale)
{
    return fmax(0, floor(length * scale / 2) / scale);
}

CursorFit figxitFit(TerminalGrid g, TerminalSurface s)
{
    CursorFit result = {0};
    if (g.cols <= 0 || g.rows <= 0 || s.scale <= 0) return result;
    bool known = g.cellWidth > 0 && g.cellHeight > 0;
    if (g.right && !known) return result;
    double title = s.focused ? 0 : s.titlebar;
    double w = figxitCellSize(g.cellWidth, s.scale, (s.width - 2 * s.paddingX) / g.cols);
    double h = figxitCellSize(g.cellHeight, s.scale, (s.height - title - 2 * s.paddingY) / g.rows);
    if (g.pane && !s.focused) {
        if (known) {
            bool fits = g.cols * g.cellWidth <= s.width * 1.02 && g.rows * g.cellHeight <= s.height * 1.02;
            double unit = s.devicePixels || !fits ? s.scale : 1;
            w = g.cellWidth / unit;
            h = g.cellHeight / unit;
        } else if (!s.allowEstimatedPane || h < 1.6 * w || h > 3 * w) {
            return result;
        }
    }
    if (!isfinite(w) || !isfinite(h) || w <= 0 || h <= 0) return result;

    double padX = s.paddingX + s.paddingCols * w;
    double padY = s.paddingY + s.paddingRows * h;
    double cols = g.right ? fmax(g.cols, floor((s.width - 2 * padX) / w + 0.01)) : g.cols;
    double spareW = s.width - cols * w - 2 * padX;
    double spareH = s.height - g.rows * h - 2 * padY;
    double rest = spareW - s.tabWidth - 2 * s.margin;
    bool besideTabs = s.sideTabs && rest >= -1 && rest <= w + s.scrollbar;
    if (!s.focused && known) {
        if (spareW < -0.02 * s.width || spareH < -0.02 * s.height) return result;
        double limit = s.sideTabs ? 2 * s.margin + w + s.scrollbar : fmin(s.maxSpareWidth, 0.12 * s.width);
        if ((spareW > limit && !besideTabs) || spareH > fmax(100, 0.2 * s.height)) {
            result.split = true;
            return result;
        }
    }

    double left = padX + (besideTabs && s.tabsLeft ? s.tabWidth + s.margin : 0);
    double top = padY;
    if (s.balanced) {
        title = fmin(title, fmax(0, spareH));
        double height = s.height - title;
        double rows = g.right ? fmax(g.rows, floor((height - 2 * padY) / h + 0.01)) : g.rows;
        double above = half(height - rows * h, s.scale);
        left = half(s.width - cols * w, s.scale);
        top = title + (s.equal ? above : fmin(above, half(2 * padX + w, s.scale))) + (rows - g.rows) * h;
    } else if (!s.focused || g.right) {
        top += g.cellHeight > 0 ? s.spareAbove * fmax(0, spareH) : title;
    }
    result.placed = true;
    result.cellWidth = w;
    result.cellHeight = h;
    result.x = left + (cols - g.cols + g.col) * w;
    result.yTop = top + g.row * h;
    result.yBelow = result.yTop + h;
    return result;
}

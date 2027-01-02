#include "PlacementCore.h"
#include <math.h>

double figxitCellSize(double pixels, double scale, double estimate)
{
    if (pixels <= 0 || scale <= 0) return estimate;
    double scaled = pixels / scale;
    return fabs(scaled - estimate) <= fabs(pixels - estimate) ? scaled : pixels;
}

static double half(double length, double scale)
{
    return fmax(0, floor(length * scale / 2) / scale);
}

static bool positive(double size)
{
    return isfinite(size) && size > 0;
}

static bool measured(TerminalGrid grid)
{
    return grid.cellWidth > 0 && grid.cellHeight > 0;
}

typedef struct {
    double width, height;
} Cell;

static Cell cellSize(TerminalGrid grid, TerminalSurface surface, PlacementPolicy policy)
{
    if (grid.pane && !surface.focused && measured(grid)) {
        bool fits = grid.cols * grid.cellWidth <= surface.width * 1.02 && grid.rows * grid.cellHeight <= surface.height * 1.02;
        double unit = policy.devicePixels || !fits ? surface.scale : 1;
        return (Cell){grid.cellWidth / unit, grid.cellHeight / unit};
    }

    double title = surface.focused ? 0 : policy.titlebar;
    double width = figxitCellSize(grid.cellWidth, surface.scale, (surface.width - 2 * policy.paddingX) / grid.cols);
    double height = figxitCellSize(grid.cellHeight, surface.scale, (surface.height - title - 2 * policy.paddingY) / grid.rows);
    if (grid.pane && !surface.focused && (!policy.allowEstimatedPane || height < 1.6 * width || height > 3 * width))
        return (Cell){0};
    return (Cell){width, height};
}

CursorFit figxitFit(TerminalGrid grid, TerminalSurface surface, PlacementPolicy policy)
{
    const CursorFit unavailable = {.status = CursorUnavailable};
    if (grid.cols <= 0 || grid.rows <= 0 || grid.col < 0 || grid.col > grid.cols || grid.row < 0 || grid.row > grid.rows
        || !positive(surface.width) || !positive(surface.height) || !positive(surface.scale)
        || !isfinite(grid.cellWidth) || !isfinite(grid.cellHeight) || grid.cellWidth < 0 || grid.cellHeight < 0
        || (grid.right && !measured(grid))) return unavailable;

    Cell cell = cellSize(grid, surface, policy);
    double w = cell.width, h = cell.height;
    if (!positive(w) || !positive(h)) return unavailable;
    double padX = policy.paddingX + policy.paddingCols * w;
    double padY = policy.paddingY + policy.paddingRows * h;
    if (!positive(surface.width - 2 * padX) || !positive(surface.height - 2 * padY) || padX < 0 || padY < 0)
        return unavailable;

    double cols = grid.right ? fmax(grid.cols, floor((surface.width - 2 * padX) / w + 0.01)) : grid.cols;
    double spareW = surface.width - cols * w - 2 * padX;
    double spareH = surface.height - grid.rows * h - 2 * padY;
    double rest = spareW - policy.tabWidth - 2 * policy.margin;
    bool besideTabs = policy.tabs != TabsNone && rest >= -1 && rest <= w + policy.scrollbar;
    if (!surface.focused && measured(grid)) {
        if (spareW < -0.02 * surface.width || spareH < -0.02 * surface.height) return unavailable;
        double limit = 0.12 * surface.width;
        if (policy.maxSpareWidth > 0) limit = fmin(limit, policy.maxSpareWidth);
        if (policy.tabs != TabsNone) limit = 2 * policy.margin + w + policy.scrollbar;
        if ((spareW > limit && !besideTabs) || spareH > fmax(100, 0.2 * surface.height))
            return (CursorFit){.status = CursorSplit};
    }

    double left = padX + (besideTabs && policy.tabs == TabsLeft ? policy.tabWidth + policy.margin : 0);
    double top = padY;
    double title = surface.focused ? 0 : policy.titlebar;
    if (policy.paddingMode != PaddingFixed) {
        title = fmin(title, fmax(0, spareH));
        double height = surface.height - title;
        double rows = grid.right ? fmax(grid.rows, floor((height - 2 * padY) / h + 0.01)) : grid.rows;
        double above = half(height - rows * h, surface.scale);
        left = half(surface.width - cols * w, surface.scale);
        if (policy.paddingMode == PaddingBalanced) above = fmin(above, half(2 * padX + w, surface.scale));
        top = title + above + (rows - grid.rows) * h;
    } else if (!surface.focused || grid.right) {
        top += grid.cellHeight > 0 ? policy.spareAbove * fmax(0, spareH) : title;
    }
    double x = left + (cols - grid.cols + grid.col) * w;
    double y = top + grid.row * h;
    if (!isfinite(x) || !isfinite(y) || !isfinite(y + h)) return unavailable;
    return (CursorFit){CursorPlaced, w, h, x, y, y + h};
}

#include "placement.h"

#include <algorithm>
#include <cmath>

#include <PlacementCore.h>

Fit fit(const Grid &grid, const QRectF &base, bool focused, qreal scale, bool physical, qreal spareAbove)
{
    const TerminalGrid cells{grid.cols, grid.rows, grid.col, grid.row, grid.cellPxW.value_or(0), grid.cellPxH.value_or(0), grid.pane, grid.right};
    TerminalSurface surface{};
    surface.width = base.width();
    surface.height = base.height();
    surface.scale = scale;
    surface.focused = focused;
    surface.devicePixels = physical;
    surface.allowEstimatedPane = true;
    surface.paddingX = grid.padX.value_or(0);
    surface.paddingY = grid.padY.value_or(0);
    surface.spareAbove = spareAbove;
    surface.maxSpareWidth = base.width();
    surface.equal = grid.balance == QLatin1String("equal");
    surface.balanced = surface.equal || grid.balance == QLatin1String("true");
    const CursorFit fit = figxitFit(cells, surface);
    if (!fit.placed) return {std::nullopt, fit.split};
    return {Placement{focused ? QStringLiteral("ax") : QStringLiteral("cg"), base, fit.cellWidth, fit.cellHeight,
                      base.left() + fit.x, base.top() + fit.yTop, base.top() + fit.yBelow}, false};
}

std::optional<QRectF> visibleSurface(const QRectF &frame, bool inScrollPane, const std::optional<QRectF> &parent)
{
    QRectF visible = frame;
    if (inScrollPane && parent) visible = frame.intersected(*parent);
    if (visible.width() > 100 && visible.height() > 100) return visible;
    return std::nullopt;
}

QRectF toGlobal(const QRectF &extents, const std::optional<QRectF> &document, const std::optional<QRectF> &host, QPointF client)
{
    if (!document || !host || host->width() <= 0 || host->height() <= 0) return extents.translated(client);
    const qreal scaleX = document->width() / host->width();
    const qreal scaleY = document->height() / host->height();
    if (scaleX <= 0 || scaleY <= 0) return extents.translated(client);
    const QPointF offset = extents.topLeft() - document->topLeft();
    return QRectF(client + QPointF(offset.x() / scaleX, offset.y() / scaleY), QSizeF(extents.width() / scaleX, extents.height() / scaleY));
}

QRect popupRect(const Placement &placement, QSize size, const QRect &bounds)
{
    qreal top = placement.yBelow + popupGap;
    qreal left = placement.x;
    if (!bounds.isEmpty()) {
        if (top + size.height() > bounds.y() + bounds.height()) top = std::max<qreal>(placement.yTop - popupGap - size.height(), bounds.y());
        left = std::min<qreal>(left, bounds.x() + bounds.width() - size.width());
        left = std::max<qreal>(left, bounds.x());
    }
    return QRect(std::lround(left), std::lround(top), size.width(), size.height());
}

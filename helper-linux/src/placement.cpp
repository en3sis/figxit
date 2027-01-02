#include "placement.h"

#include <algorithm>
#include <cmath>

#include <PlacementCore.h>

Fit fit(const Grid &grid, const QRectF &base, bool focused, qreal scale, const TerminalProfile &terminal)
{
    const TerminalGrid cells{grid.cols, grid.rows, grid.col, grid.row, grid.cellPxW.value_or(0), grid.cellPxH.value_or(0), grid.pane, grid.right};
    const TerminalSurface surface{base.width(), base.height(), scale, focused};
    PlacementPolicy policy{};
    policy.devicePixels = terminal.devicePixels;
    policy.allowEstimatedPane = true;
    policy.spareAbove = terminal.spareAbove;
    const bool provided = grid.padX || grid.padY || !grid.balance.isEmpty();
    policy.paddingX = provided ? grid.padX.value_or(0) : terminal.padding.x();
    policy.paddingY = provided ? grid.padY.value_or(0) : terminal.padding.y();
    const QString &balance = provided ? grid.balance : terminal.balance;
    if (balance == QLatin1String("equal")) policy.paddingMode = PaddingEqual;
    if (balance == QLatin1String("true")) policy.paddingMode = PaddingBalanced;
    const CursorFit fit = figxitFit(cells, surface, policy);
    if (fit.status != CursorPlaced) return {std::nullopt, fit.status == CursorSplit};
    return {Placement{focused ? QStringLiteral("ax") : QStringLiteral("cg"), base, fit.cellWidth, fit.cellHeight,
                      base.left() + fit.x, base.top() + fit.yTop, base.top() + fit.yBelow,
                      policy.paddingMode == PaddingFixed ? QStringLiteral("off") : balance}, false};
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

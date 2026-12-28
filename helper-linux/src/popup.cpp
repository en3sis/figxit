#include "icons.h"
#include "popup.h"
#include "surface.h"
#include "theme.h"

#include <QFontDatabase>
#include <QFontMetricsF>
#include <QGuiApplication>
#include <QPainter>
#include <QScreen>
#include <QSurfaceFormat>
#include <algorithm>
#include <cmath>

static QList<bool> headed(const QList<Item> &items)
{
    QList<bool> marks;
    for (int index = 0; index < items.size(); ++index) {
        const QString &group = items.at(index).group;
        marks.append(!group.isEmpty() && (index == 0 || items.at(index - 1).group != group));
    }
    return marks;
}

static QColor tintColor(const QString &hex)
{
    bool ok = false;
    const uint value = hex.size() == 6 ? hex.toUInt(&ok, 16) : 0;
    return ok ? QColor((value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF) : QColor(0x8E, 0x8E, 0x93);
}

ListWindow::ListWindow()
    : m_icons(iconDirectory())
{
    QSurfaceFormat format = this->format();
    format.setAlphaBufferSize(8);
    setFormat(format);
    setFlags(Qt::FramelessWindowHint | Qt::WindowDoesNotAcceptFocus | Qt::WindowTransparentForInput);

    m_labelFont = QFontDatabase::systemFont(QFontDatabase::FixedFont);
    m_labelFont.setWeight(QFont::Medium);
    m_detailFont = QGuiApplication::font();
    setLook(m_colors, m_metrics);

    m_fade.setDuration(fadeMs);
    m_fade.setStartValue(0.0);
    m_fade.setEndValue(1.0);
    m_fade.setEasingCurve(QEasingCurve::OutQuad);
    connect(&m_fade, &QVariantAnimation::valueChanged, this, [this] { update(); });
}

Metrics Metrics::compact()
{
    Metrics m;
    m.rowHeight = 20;
    m.inset = 3;
    m.tile = 15;
    m.tileRadius = 4;
    m.tileX = 4;
    m.labelOffset = 25;
    m.rowRadius = 4;
    m.minWidth = 180;
    m.detailGap = 10;
    m.corner = 8;
    m.labelSize = 12;
    m.detailSize = 11;
    return m;
}

qreal ListWindow::nameRoom() const
{
    return maxWidth - 2 * m_metrics.inset - m_metrics.labelOffset - 10;
}

qreal ListWindow::nameWidth(const QString &label) const
{
    QFont bold = m_labelFont;
    bold.setWeight(QFont::Bold);
    return std::ceil(QFontMetricsF(bold).horizontalAdvance(label));
}

qreal ListWindow::columnFor(const Rows &rows) const
{
    qreal widest = nameWidth(rows.longest);
    if (rows.longest.isEmpty()) {
        for (const Item &item : rows.items) widest = std::max(widest, nameWidth(item.label));
    }
    return std::min(widest, nameRoom() * columnShare);
}

std::optional<DetailSpan> ListWindow::detailSpan(const Item &item, qreal column, qreal room, bool whole) const
{
    if (item.detail.isEmpty()) return std::nullopt;
    const qreal start = (whole ? std::max(column, nameWidth(item.label)) : column) + m_metrics.detailGap;
    const qreal full = std::ceil(QFontMetricsF(m_detailFont).horizontalAdvance(item.detail));
    if (room - start < std::min(full, detailMinimum)) return std::nullopt;
    return DetailSpan{start, std::min(full, room - start)};
}

QFont ListWindow::actionFont() const
{
    QFont font = m_detailFont;
    font.setWeight(QFont::DemiBold);
    return font;
}

qreal ListWindow::actionWidth(const Item &item) const
{
    return item.action.isEmpty() ? 0 : std::ceil(QFontMetricsF(actionFont()).horizontalAdvance(item.action)) + 2 * actionPadding;
}

qreal ListWindow::ending(const Item &item, qreal room) const
{
    const qreal width = actionWidth(item);
    if (width == 0) return 0;
    const qreal taken = width - 10 + m_metrics.detailGap;
    return nameWidth(item.label) + taken <= room ? taken : 0;
}

void ListWindow::paintAction(QPainter &painter, const Item &item, const QRectF &row, const QPalette &palette) const
{
    const qreal width = actionWidth(item);
    const QRectF end(row.right() - width, row.top(), width, row.height());
    const QColor accent = palette.color(QPalette::Highlight);
    const bool caution = item.tint == QLatin1String("D70015");
    const QColor toward = caution ? tintColor(item.tint) : QColor(Qt::black);
    const qreal share = caution ? 0.5 : 0.2;
    const auto mixed = [share](int from, int to) { return int(std::lround(from + (to - from) * share)); };
    painter.save();
    painter.setClipRect(end);
    painter.setPen(Qt::NoPen);
    painter.setBrush(QColor(mixed(accent.red(), toward.red()), mixed(accent.green(), toward.green()), mixed(accent.blue(), toward.blue())));
    painter.drawRoundedRect(row, m_metrics.rowRadius, m_metrics.rowRadius);
    painter.restore();
    painter.setFont(actionFont());
    painter.setPen(palette.color(QPalette::HighlightedText));
    painter.drawText(end, Qt::AlignCenter, item.action);
}

static QString counterText(const Rows &rows, int selected)
{
    return selected < 0 ? QString::number(rows.total) : QStringLiteral("%1/%2").arg(rows.first + selected + 1).arg(rows.total);
}

static bool hasFooter(const Rows &rows)
{
    return !rows.note.isEmpty() || rows.total > rows.items.size();
}

QSize ListWindow::sizeFor(const Rows &rows, qreal column) const
{
    const QFontMetricsF detail(m_detailFont);
    qreal row = 0;
    for (const Item &item : rows.items) {
        const auto span = detailSpan(item, column, nameRoom());
        row = std::max(row, std::max(span ? span->start + span->width : 0, std::min(nameWidth(item.label), nameRoom())) + ending(item, nameRoom()));
    }
    const qreal counter = rows.total > rows.items.size() ? detail.horizontalAdvance(counterText(rows, rows.total - rows.first - 1)) + m_metrics.detailGap : 0;
    const qreal widest = std::max(row, detail.horizontalAdvance(rows.note) + counter);
    const qreal width = std::min(std::max(widest + 2 * m_metrics.inset + m_metrics.labelOffset + 14, m_metrics.minWidth), qreal(maxWidth));
    return QSize(std::ceil(width), std::ceil(heightFor(rows.items, rows)));
}

qreal ListWindow::heightFor(const QList<Item> &items, const Rows &rows) const
{
    const qreal footer = !rows.note.isEmpty() || rows.total > items.size() ? footerHeight() : 0;
    return items.size() * m_metrics.rowHeight + headed(items).count(true) * headerHeight() + 2 * m_metrics.inset + footer;
}

Rows ListWindow::fitting(Rows rows, const Placement &placement, int lines, const QRect &bounds) const
{
    const qreal half = placement.cellH * lines / 2;
    qreal limit = half;
    if (!bounds.isEmpty()) {
        const qreal below = bounds.y() + bounds.height() - placement.yBelow - popupGap;
        const qreal above = placement.yTop - popupGap - bounds.y();
        const qreal side = heightFor(rows.items.mid(0, fewest), rows) <= below ? below : std::max(below, above);
        limit = rows.fixed ? side : std::min(side, half);
    } else if (rows.fixed) {
        return rows;
    }
    while (rows.items.size() > fewest && heightFor(rows.items, rows) > limit) {
        if (rows.selected < rows.items.size() - 1) {
            rows.items.removeLast();
        } else {
            rows.items.removeFirst();
            ++rows.first;
            --rows.selected;
        }
    }
    return rows;
}

qreal ListWindow::headerHeight() const
{
    return std::round(m_metrics.rowHeight * 0.8);
}

void ListWindow::paintHeader(QPainter &painter, const QString &group, const QRectF &row, const QColor &color) const
{
    QFont font = m_detailFont;
    font.setPixelSize(m_metrics.detailSize - 1);
    font.setWeight(QFont::Medium);
    const QFontMetricsF metrics(font);
    const qreal height = headerHeight();
    const qreal x = row.left() + m_metrics.tileX;
    const qreal room = row.right() - 8 - x;
    const QString text = metrics.elidedText(group, Qt::ElideRight, room);
    const QRectF area(x, row.top() - height + 2, metrics.horizontalAdvance(text) + 1, height);
    painter.setFont(font);
    painter.setPen(color);
    painter.drawText(area, Qt::AlignVCenter | Qt::AlignLeft, text);
    const qreal end = x + metrics.horizontalAdvance(text) + 8;
    if (end >= row.right() - 8) return;
    QColor line = color;
    line.setAlphaF(color.alphaF() * 0.45);
    painter.setPen(Qt::NoPen);
    painter.setBrush(line);
    painter.drawRect(QRectF(end, std::round(area.center().y()) + 0.5, row.right() - 8 - end, 0.5));
}

qreal ListWindow::footerHeight() const
{
    return std::round(m_metrics.rowHeight * 0.85);
}

void ListWindow::paintFooter(QPainter &painter, const QSizeF &size, const QColor &color) const
{
    const Metrics &m = m_metrics;
    const qreal top = (m_rows.items.isEmpty() ? m.inset : rowRect(m_rows.items.size() - 1, size.width()).bottom()) + m.inset / 2;
    QColor line = color;
    line.setAlphaF(0.25);
    painter.setPen(Qt::NoPen);
    painter.setBrush(line);
    painter.drawRect(QRectF(m.inset + 6, top, size.width() - 2 * m.inset - 12, 0.5));

    const qreal mid = top + m.inset / 2 + footerHeight() / 2;
    const QFontMetricsF metrics(m_detailFont);
    qreal right = size.width() - m.inset - 10;
    painter.setFont(m_detailFont);
    painter.setPen(color);
    if (m_rows.total > m_rows.items.size()) {
        const QString counter = counterText(m_rows, m_rows.selected);
        painter.drawText(QRectF(m.inset, mid - footerHeight() / 2, right - m.inset, footerHeight()), Qt::AlignVCenter | Qt::AlignRight, counter);
        right -= metrics.horizontalAdvance(counter) + m.detailGap;
    }
    if (m_rows.note.isEmpty()) return;

    const QPointF center(m.inset + m.tileX + m.tile / 2, mid);
    const qreal radius = m_detailFont.pixelSize() / 2.0;
    painter.setPen(QPen(color, 1.2));
    painter.setBrush(Qt::NoBrush);
    painter.drawEllipse(center, radius, radius);
    painter.setPen(QPen(color, 1.4, Qt::SolidLine, Qt::RoundCap));
    painter.drawLine(QPointF(center.x(), center.y() - radius * 0.5), QPointF(center.x(), center.y() + radius * 0.1));
    painter.drawPoint(QPointF(center.x(), center.y() + radius * 0.5));

    const qreal x = m.inset + m.labelOffset;
    const QString text = metrics.elidedText(m_rows.note, Qt::ElideRight, right - x);
    painter.setPen(color);
    painter.drawText(QRectF(x, mid - footerHeight() / 2, metrics.horizontalAdvance(text) + 1, footerHeight()), Qt::AlignVCenter | Qt::AlignLeft, text);
}

void ListWindow::setLook(const QPalette &colors, const Metrics &metrics)
{
    m_colors = colors;
    m_metrics = metrics;
    m_labelFont.setPixelSize(metrics.labelSize);
    m_detailFont.setPixelSize(metrics.detailSize);
    update();
}

void ListWindow::setRows(const Rows &rows, qreal column)
{
    m_rows = rows;
    m_rows.selected = rows.selected < 0 ? -1 : std::min(rows.selected, int(rows.items.size()) - 1);
    m_column = column;
    update();
}

void ListWindow::select(int index)
{
    if (index == m_rows.selected) return;
    m_rows.selected = index;
    update();
}

QRectF ListWindow::rowRect(int index, qreal width) const
{
    const qreal headers = headed(m_rows.items).mid(0, index + 1).count(true) * headerHeight();
    return QRectF(m_metrics.inset, m_metrics.inset + index * m_metrics.rowHeight + headers, width - 2 * m_metrics.inset, m_metrics.rowHeight);
}

QImage ListWindow::render(const QSize &size, qreal ratio) const
{
    const QSize whole = size.grownBy(QMargins(shadow, shadow, shadow, shadow));
    QImage image(QSize(std::ceil(whole.width() * ratio), std::ceil(whole.height() * ratio)), QImage::Format_ARGB32_Premultiplied);
    image.setDevicePixelRatio(ratio);
    image.fill(Qt::transparent);
    QPainter painter(&image);
    painter.translate(shadow, shadow);
    paint(painter, size, m_colors);
    return image;
}

void ListWindow::showEvent(QShowEvent *event)
{
    m_fade.start();
    QRasterWindow::showEvent(event);
}

void ListWindow::paintEvent(QPaintEvent *)
{
    QPainter painter(this);
    painter.setCompositionMode(QPainter::CompositionMode_Source);
    painter.fillRect(QRect(QPoint(), size()), Qt::transparent);
    painter.setCompositionMode(QPainter::CompositionMode_SourceOver);
    painter.save();
    painter.translate(shadow, shadow);
    paint(painter, size().shrunkBy(QMargins(shadow, shadow, shadow, shadow)), m_colors);
    painter.restore();
    if (m_fade.state() != QAbstractAnimation::Running) return;
    painter.setCompositionMode(QPainter::CompositionMode_DestinationIn);
    painter.fillRect(QRect(QPoint(), size()), QColor::fromRgbF(0, 0, 0, m_fade.currentValue().toFloat()));
}

static void paintShadow(QPainter &painter, const QSizeF &size, qreal corner)
{
    painter.setPen(Qt::NoPen);
    painter.setBrush(QColor(0, 0, 0, 3));
    for (int spread = 1; spread <= ListWindow::shadow - 4; ++spread) {
        const QRectF rect = QRectF(QPointF(0, 4), size).adjusted(-spread, -spread, spread, spread);
        painter.drawRoundedRect(rect, corner + spread, corner + spread);
    }
}

QSet<int> shownHits(const QString &label, const QString &shown, const QSet<int> &hits)
{
    const QList<uint> whole = label.toUcs4();
    const QList<uint> cut = shown.toUcs4();
    if (whole == cut) return hits;
    const auto head = std::mismatch(whole.begin(), whole.end(), cut.begin(), cut.end()).first - whole.begin();
    const auto removed = whole.size() - cut.size();
    QSet<int> kept;
    for (const int hit : hits) {
        if (hit < head) kept.insert(hit);
        else if (hit > head + removed) kept.insert(hit - removed);
    }
    return kept;
}

void ListWindow::paintName(QPainter &painter, const Item &item, const QRectF &area, const QColor &ink, const QColor &highlight) const
{
    QFont bold = m_labelFont;
    bold.setWeight(QFont::Bold);
    const QString fitted = QFontMetricsF(item.hits.isEmpty() ? m_labelFont : bold).elidedText(item.label, Qt::ElideMiddle, area.width());
    const QSet<int> hits = shownHits(item.label, fitted, item.hits);
    if (hits.isEmpty()) {
        painter.setPen(ink);
        painter.setFont(m_labelFont);
        painter.drawText(area, Qt::AlignVCenter | Qt::AlignLeft, fitted);
        return;
    }
    qreal x = area.left();
    int at = 0;
    for (const char32_t letter : fitted.toUcs4()) {
        const bool hit = hits.contains(at++);
        const QString text = QString::fromUcs4(&letter, 1);
        painter.setFont(hit ? bold : m_labelFont);
        painter.setPen(hit ? highlight : ink);
        painter.drawText(QRectF(x, area.top(), area.right() - x + 1, area.height()), Qt::AlignVCenter | Qt::AlignLeft, text);
        x += QFontMetricsF(painter.font()).horizontalAdvance(text);
    }
}

void ListWindow::paint(QPainter &painter, const QSizeF &size, const QPalette &palette) const
{
    painter.setRenderHint(QPainter::Antialiasing);
    const Metrics &m = m_metrics;

    paintShadow(painter, size, m.corner);
    const QColor background = palette.color(QPalette::Window);
    QColor border = palette.color(QPalette::WindowText);
    border.setAlphaF(0.18);
    painter.setPen(QPen(border, 1));
    painter.setBrush(background);
    painter.drawRoundedRect(QRectF(0.5, 0.5, size.width() - 1, size.height() - 1), m.corner, m.corner);

    const QFontMetricsF detailMetrics(m_detailFont);
    const QList<bool> headers = headed(m_rows.items);
    QColor headerColor = palette.color(QPalette::WindowText);
    headerColor.setAlphaF(0.55);
    for (int index = 0; index < m_rows.items.size(); ++index) {
        const Item &item = m_rows.items.at(index);
        const QRectF row = rowRect(index, size.width());
        if (headers.at(index)) paintHeader(painter, item.group, row, headerColor);
        const bool active = index == m_rows.selected;
        if (active) {
            painter.setPen(Qt::NoPen);
            painter.setBrush(palette.color(QPalette::Highlight));
            painter.drawRoundedRect(row, m.rowRadius, m.rowRadius);
        }

        const QColor tint = tintColor(item.tint);
        const qreal ratio = painter.device()->devicePixelRatioF();
        const QImage glyph = iconGlyph(iconFile(m_icons, item.icon), wantsDarkGlyph(tint), ratio, 13 * std::min(qreal(1), m.tile / 20));
        if (!glyph.isNull()) {
            const QRectF tile(row.left() + m.tileX, row.center().y() - m.tile / 2, m.tile, m.tile);
            painter.setPen(QPen(QColor(255, 255, 255, 46), 0.5));
            painter.setBrush(tint);
            painter.drawRoundedRect(tile, m.tileRadius, m.tileRadius);
            const QSizeF size = glyph.deviceIndependentSize();
            const QPointF at(std::round((tile.center().x() - size.width() / 2) * ratio) / ratio, std::round((tile.center().y() - size.height() / 2) * ratio) / ratio);
            painter.drawImage(at, glyph);
        }

        const QColor labelColor = palette.color(active ? QPalette::HighlightedText : QPalette::WindowText);
        const qreal labelX = row.left() + m.labelOffset;
        const qreal taken = active ? ending(item, row.right() - 10 - labelX) : 0;
        if (taken > 0) paintAction(painter, item, row, palette);
        const qreal right = row.right() - 10 - taken;
        const QColor highlight = active ? labelColor : highlightInk(palette);
        const bool said = taken > 0 && item.detail == QLatin1String("Run");
        const auto span = said ? std::nullopt : detailSpan(item, m_column, right - labelX, active);
        paintName(painter, item, QRectF(labelX, row.top(), span ? span->start - m.detailGap : right - labelX, row.height()), labelColor, highlight);

        if (!span) continue;
        const qreal x = labelX + span->start;
        painter.setFont(m_detailFont);
        QColor detailColor = labelColor;
        detailColor.setAlphaF(!active ? 0.55 : span->start > m_column + m.detailGap ? 0.5 : 0.8);
        painter.setPen(detailColor);
        painter.drawText(QRectF(x, row.top(), right - x + 1, row.height()), Qt::AlignVCenter | Qt::AlignLeft, detailMetrics.elidedText(item.detail, Qt::ElideRight, right - x));
    }

    if (!hasFooter(m_rows)) return;
    QColor footerColor = palette.color(QPalette::WindowText);
    footerColor.setAlphaF(0.55);
    paintFooter(painter, size, footerColor);
}

Popup::Popup(ListWindow *window, PopupSurface *surface)
    : m_window(window)
    , m_surface(surface)
{
}

void Popup::setPreferences(const Preferences *preferences)
{
    m_preferences = preferences;
}

bool Popup::open()
{
    if (m_surface->visible(m_window)) return false;
    const Theme theme = m_preferences ? m_preferences->theme() : Theme::System;
    m_window->setLook(popupPalette(theme), m_preferences && m_preferences->compact() ? Metrics::compact() : Metrics());
    return true;
}

Rows Popup::fitting(const Rows &rows, const Placement &placement, int lines, QScreen *screen)
{
    open();
    return m_window->fitting(rows, placement, lines, screen ? screen->geometry() : QRect());
}

QRect Popup::show(const Rows &rows, const Placement &placement, QScreen *screen)
{
    if (rows.items.isEmpty()) {
        hide();
        return {};
    }
    const bool opening = open();
    const qreal column = m_window->columnFor(rows);
    const QSize needed = m_window->sizeFor(rows, column);
    const int stepped = int(std::ceil(needed.width() / double(widthStep))) * widthStep;
    m_width = std::min(std::max(opening ? 0 : m_width, stepped), int(ListWindow::maxWidth));
    m_window->setRows(rows, column);
    const QRect rect = popupRect(placement, QSize(m_width, needed.height()), screen ? screen->geometry() : QRect());
    m_surface->place(rect, screen);
    if (!m_surface->visible(m_window)) m_surface->show(m_window);
    return rect;
}

void Popup::select(int index)
{
    m_window->select(index);
    if (m_surface) m_surface->redraw();
}

void Popup::hide()
{
    if (m_surface) m_surface->hide(m_window);
    else m_window->hide();
}

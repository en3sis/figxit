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

QSize ListWindow::sizeFor(const QList<Item> &items, const QString &note) const
{
    const QFontMetricsF label(m_labelFont);
    const QFontMetricsF detail(m_detailFont);
    qreal widest = 0;
    for (const Item &item : items) {
        const qreal detailWidth = item.detail.isEmpty() ? 0 : detail.horizontalAdvance(item.detail) + m_metrics.detailGap + 8;
        widest = std::max(widest, label.horizontalAdvance(item.label) + detailWidth);
    }
    if (!note.isEmpty()) widest = std::max(widest, detail.horizontalAdvance(note));
    const qreal width = std::min(std::max(widest + 2 * m_metrics.inset + m_metrics.labelOffset + 14, m_metrics.minWidth), qreal(maxWidth));
    const qreal footer = note.isEmpty() ? 0 : footerHeight();
    const qreal headers = headed(items).count(true) * headerHeight();
    return QSize(std::ceil(width), std::ceil(items.size() * m_metrics.rowHeight + headers + 2 * m_metrics.inset + footer));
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

void ListWindow::paintNote(QPainter &painter, const QSizeF &size, const QColor &color) const
{
    const Metrics &m = m_metrics;
    const qreal top = (m_items.isEmpty() ? m.inset : rowRect(m_items.size() - 1, size.width()).bottom()) + m.inset / 2;
    QColor line = color;
    line.setAlphaF(0.25);
    painter.setPen(Qt::NoPen);
    painter.setBrush(line);
    painter.drawRect(QRectF(m.inset + 6, top, size.width() - 2 * m.inset - 12, 0.5));

    const qreal mid = top + m.inset / 2 + footerHeight() / 2;
    const QPointF center(m.inset + m.tileX + m.tile / 2, mid);
    const qreal radius = m_detailFont.pixelSize() / 2.0;
    painter.setPen(QPen(color, 1.2));
    painter.setBrush(Qt::NoBrush);
    painter.drawEllipse(center, radius, radius);
    painter.setPen(QPen(color, 1.4, Qt::SolidLine, Qt::RoundCap));
    painter.drawLine(QPointF(center.x(), center.y() - radius * 0.5), QPointF(center.x(), center.y() + radius * 0.1));
    painter.drawPoint(QPointF(center.x(), center.y() + radius * 0.5));

    const QFontMetricsF metrics(m_detailFont);
    const qreal x = m.inset + m.labelOffset;
    const QString text = metrics.elidedText(m_note, Qt::ElideRight, size.width() - m.inset - 10 - x);
    painter.setFont(m_detailFont);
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

void ListWindow::setItems(const QList<Item> &items, const QString &note, int selected)
{
    m_items = items;
    m_note = note;
    m_selected = selected;
    update();
}

void ListWindow::select(int index)
{
    if (index == m_selected) return;
    m_selected = index;
    update();
}

QRectF ListWindow::rowRect(int index, qreal width) const
{
    const qreal headers = headed(m_items).mid(0, index + 1).count(true) * headerHeight();
    return QRectF(m_metrics.inset, m_metrics.inset + index * m_metrics.rowHeight + headers, width - 2 * m_metrics.inset, m_metrics.rowHeight);
}

QImage ListWindow::render(const QSize &size, qreal ratio) const
{
    QImage image(QSize(std::ceil(size.width() * ratio), std::ceil(size.height() * ratio)), QImage::Format_ARGB32_Premultiplied);
    image.setDevicePixelRatio(ratio);
    image.fill(Qt::transparent);
    QPainter painter(&image);
    paint(painter, size, m_colors);
    return image;
}

void ListWindow::paintEvent(QPaintEvent *)
{
    QPainter painter(this);
    painter.setCompositionMode(QPainter::CompositionMode_Source);
    painter.fillRect(QRect(QPoint(), size()), Qt::transparent);
    painter.setCompositionMode(QPainter::CompositionMode_SourceOver);
    paint(painter, size(), m_colors);
}

void ListWindow::paint(QPainter &painter, const QSizeF &size, const QPalette &palette) const
{
    painter.setRenderHint(QPainter::Antialiasing);
    const Metrics &m = m_metrics;

    QColor background = palette.color(QPalette::Window);
    background.setAlphaF(0.97);
    QColor border = palette.color(QPalette::WindowText);
    border.setAlphaF(0.18);
    painter.setPen(QPen(border, 1));
    painter.setBrush(background);
    painter.drawRoundedRect(QRectF(0.5, 0.5, size.width() - 1, size.height() - 1), m.corner, m.corner);

    const QFontMetricsF labelMetrics(m_labelFont);
    const QFontMetricsF detailMetrics(m_detailFont);
    const QList<bool> headers = headed(m_items);
    QColor headerColor = palette.color(QPalette::WindowText);
    headerColor.setAlphaF(0.55);
    for (int index = 0; index < m_items.size(); ++index) {
        const Item &item = m_items.at(index);
        const QRectF row = rowRect(index, size.width());
        if (headers.at(index)) paintHeader(painter, item.group, row, headerColor);
        const bool active = index == m_selected;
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
        QColor detailColor = labelColor;
        detailColor.setAlphaF(active ? 0.8 : 0.55);

        const qreal labelX = row.left() + m.labelOffset;
        const QString label = labelMetrics.elidedText(item.label, Qt::ElideRight, row.right() - 10 - labelX);
        const qreal labelWidth = labelMetrics.horizontalAdvance(label);
        painter.setFont(m_labelFont);
        painter.setPen(labelColor);
        painter.drawText(QRectF(labelX, row.top(), labelWidth + 1, row.height()), Qt::AlignVCenter | Qt::AlignLeft, label);

        if (item.detail.isEmpty()) continue;
        const qreal fullWidth = detailMetrics.horizontalAdvance(item.detail);
        const qreal x = std::max(labelX + labelWidth + m.detailGap, row.right() - 10 - fullWidth);
        const QString detail = detailMetrics.elidedText(item.detail, Qt::ElideRight, row.right() - 10 - x);
        if (detail.isEmpty()) continue;
        painter.setFont(m_detailFont);
        painter.setPen(detailColor);
        painter.drawText(QRectF(x, row.top(), detailMetrics.horizontalAdvance(detail) + 1, row.height()), Qt::AlignVCenter | Qt::AlignLeft, detail);
    }

    if (m_note.isEmpty()) return;
    QColor noteColor = palette.color(QPalette::WindowText);
    noteColor.setAlphaF(0.55);
    paintNote(painter, size, noteColor);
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

QRect Popup::show(const QList<Item> &items, const QString &note, int selected, const Placement &placement, QScreen *screen)
{
    if (items.isEmpty()) {
        hide();
        return {};
    }
    const bool opening = !m_surface->visible(m_window);
    if (opening) {
        const Theme theme = m_preferences ? m_preferences->theme() : Theme::System;
        m_window->setLook(popupPalette(theme), m_preferences && m_preferences->compact() ? Metrics::compact() : Metrics());
    }
    const QSize needed = m_window->sizeFor(items, note);
    const int stepped = int(std::ceil(needed.width() / double(widthStep))) * widthStep;
    m_width = std::min(std::max(opening ? 0 : m_width, stepped), int(ListWindow::maxWidth));
    m_window->setItems(items, note, selected < 0 ? -1 : std::min(selected, int(items.size()) - 1));
    const QRect rect = popupRect(placement, QSize(m_width, needed.height()), screen ? screen->geometry() : QRect());
    m_surface->place(rect, screen);
    if (opening) m_surface->show(m_window);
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

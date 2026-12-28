#pragma once

#include "placement.h"
#include "preferences.h"
#include "protocol.h"

#include <QFont>
#include <QPalette>
#include <QRasterWindow>
#include <QVariantAnimation>

#include <optional>

class PopupSurface;
class QScreen;

struct Metrics {
    qreal rowHeight = 28;
    qreal inset = 5;
    qreal tile = 20;
    qreal tileRadius = 5.5;
    qreal tileX = 7;
    qreal labelOffset = 36;
    qreal rowRadius = 6;
    qreal minWidth = 260;
    qreal detailGap = 16;
    qreal corner = 9;
    int labelSize = 13;
    int detailSize = 12;

    static Metrics compact();
};

struct DetailSpan {
    qreal start = 0;
    qreal width = 0;
};

QSet<int> shownHits(const QString &label, const QString &shown, const QSet<int> &hits);

class ListWindow : public QRasterWindow
{
    Q_OBJECT

public:
    static constexpr int maxWidth = 580;
    static constexpr int shadow = 18;
    static constexpr int fadeMs = 80;
    static constexpr qreal detailMinimum = 80;
    static constexpr qreal actionPadding = 10;
    static constexpr int fewest = 8;
    static constexpr qreal columnShare = 0.45;

    ListWindow();

    qreal columnFor(const Rows &rows) const;
    QSize sizeFor(const Rows &rows, qreal column) const;
    void setLook(const QPalette &colors, const Metrics &metrics);
    Rows fitting(Rows rows, const Placement &placement, int lines, const QRect &bounds) const;
    void setRows(const Rows &rows, qreal column);
    void select(int index);
    void paint(QPainter &painter, const QSizeF &size, const QPalette &palette) const;
    QImage render(const QSize &size, qreal ratio) const;

protected:
    void paintEvent(QPaintEvent *event) override;
    void showEvent(QShowEvent *event) override;

private:
    QRectF rowRect(int index, qreal width) const;
    qreal heightFor(const QList<Item> &items, const Rows &rows) const;
    qreal footerHeight() const;
    qreal headerHeight() const;
    void paintHeader(QPainter &painter, const QString &group, const QRectF &row, const QColor &color) const;
    void paintFooter(QPainter &painter, const QSizeF &size, const QColor &color) const;
    void paintName(QPainter &painter, const Item &item, const QRectF &area, const QColor &ink, const QColor &highlight) const;
    void paintAction(QPainter &painter, const Item &item, const QRectF &row, const QPalette &palette) const;
    QFont actionFont() const;
    qreal actionWidth(const Item &item) const;
    qreal ending(const Item &item, qreal room) const;
    qreal nameRoom() const;
    qreal nameWidth(const QString &label) const;
    std::optional<DetailSpan> detailSpan(const Item &item, qreal column, qreal room, bool whole = false) const;

    Metrics m_metrics;
    QString m_icons;
    QFont m_labelFont;
    QFont m_detailFont;
    QPalette m_colors;
    Rows m_rows;
    qreal m_column = 0;
    QVariantAnimation m_fade;
};

class Popup
{
public:
    static constexpr int widthStep = 20;

    Popup(ListWindow *window, PopupSurface *surface);

    void setPreferences(const Preferences *preferences);

    Rows fitting(const Rows &rows, const Placement &placement, int lines, QScreen *screen);
    QRect show(const Rows &rows, const Placement &placement, QScreen *screen);
    void select(int index);
    void hide();

private:
    bool open();

    ListWindow *m_window;
    PopupSurface *m_surface;
    const Preferences *m_preferences = nullptr;
    int m_width = 0;
};

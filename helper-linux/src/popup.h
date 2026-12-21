#pragma once

#include "placement.h"
#include "preferences.h"
#include "protocol.h"

#include <QFont>
#include <QPalette>
#include <QRasterWindow>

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

class ListWindow : public QRasterWindow
{
    Q_OBJECT

public:
    static constexpr int maxWidth = 580;

    ListWindow();

    QSize sizeFor(const QList<Item> &items, const QString &note = {}) const;
    void setLook(const QPalette &colors, const Metrics &metrics);
    void setItems(const QList<Item> &items, const QString &note, int selected);
    void select(int index);
    void paint(QPainter &painter, const QSizeF &size, const QPalette &palette) const;
    QImage render(const QSize &size, qreal ratio) const;

protected:
    void paintEvent(QPaintEvent *event) override;

private:
    QRectF rowRect(int index, qreal width) const;
    qreal footerHeight() const;
    qreal headerHeight() const;
    void paintHeader(QPainter &painter, const QString &group, const QRectF &row, const QColor &color) const;
    void paintNote(QPainter &painter, const QSizeF &size, const QColor &color) const;

    Metrics m_metrics;
    QString m_icons;
    QFont m_labelFont;
    QFont m_detailFont;
    QPalette m_colors;
    QList<Item> m_items;
    QString m_note;
    int m_selected = -1;
};

class Popup
{
public:
    static constexpr int widthStep = 20;

    Popup(ListWindow *window, PopupSurface *surface);

    void setPreferences(const Preferences *preferences);

    QRect show(const QList<Item> &items, const QString &note, int selected, const Placement &placement, QScreen *screen);
    void select(int index);
    void hide();

private:
    ListWindow *m_window;
    PopupSurface *m_surface;
    const Preferences *m_preferences = nullptr;
    int m_width = 0;
};

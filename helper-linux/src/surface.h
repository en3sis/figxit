#pragma once

#include <QRect>
#include <QString>
#include <QWindow>

class QScreen;

class PopupSurface
{
public:
    virtual ~PopupSurface() = default;

    virtual void place(const QRect &rect, QScreen *screen) = 0;
    virtual void show(QWindow *window) { window->show(); }
    virtual void hide(QWindow *window) { window->hide(); }
    virtual bool visible(const QWindow *window) const { return window->isVisible(); }
    virtual void redraw() {}
    virtual bool ready() const { return true; }
    virtual QString desktop() const { return {}; }
};

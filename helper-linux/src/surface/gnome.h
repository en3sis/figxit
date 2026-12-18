#pragma once

#include "../surface.h"

class ListWindow;

class GnomeSurface : public PopupSurface
{
public:
    explicit GnomeSurface(ListWindow *window);

    static bool available();

    void place(const QRect &rect, QScreen *screen) override;
    void show(QWindow *window) override;
    void hide(QWindow *window) override;
    bool visible(const QWindow *window) const override;
    void redraw() override;
    bool ready() const override;
    QString desktop() const override;

private:
    void send();

    ListWindow *m_list;
    QRect m_rect;
    qreal m_ratio = 1;
    bool m_shown = false;
};

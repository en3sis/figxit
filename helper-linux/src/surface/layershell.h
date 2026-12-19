#pragma once

#include "../surface.h"

class QWindow;

namespace LayerShellQt
{
class Window;
}

class LayerShellSurface : public PopupSurface
{
public:
    LayerShellSurface(QWindow *window, QString desktop);

    void place(const QRect &rect, QScreen *screen) override;
    QString desktop() const override { return m_desktop; }

private:
    QWindow *m_window;
    LayerShellQt::Window *m_layer;
    QScreen *m_screen = nullptr;
    QString m_desktop;
};

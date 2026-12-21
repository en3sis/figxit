#include "gnome.h"
#include "../gnomeshell.h"
#include "../popup.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusMessage>
#include <QDBusReply>
#include <QGuiApplication>
#include <QImage>
#include <QScreen>

GnomeSurface::GnomeSurface(ListWindow *window)
    : m_list(window)
{
}

bool GnomeSurface::available()
{
    const QDBusConnection bus = QDBusConnection::sessionBus();
    return bus.isConnected() && bus.interface()->isServiceRegistered(GnomeShell::service);
}

void GnomeSurface::place(const QRect &rect, QScreen *screen)
{
    m_rect = rect;
    m_ratio = screen ? screen->devicePixelRatio() : qGuiApp->devicePixelRatio();
    if (m_shown) send();
}

void GnomeSurface::show(QWindow *)
{
    m_shown = true;
    send();
}

void GnomeSurface::hide(QWindow *)
{
    if (!m_shown) return;
    m_shown = false;
    QDBusConnection::sessionBus().send(GnomeShell::call(QStringLiteral("Hide")));
}

bool GnomeSurface::visible(const QWindow *) const
{
    return m_shown;
}

void GnomeSurface::redraw()
{
    if (m_shown) send();
}

bool GnomeSurface::ready() const
{
    const QDBusReply<uint> version = QDBusConnection::sessionBus().call(GnomeShell::call(QStringLiteral("Version")), QDBus::Block, 300);
    return version.isValid() && version.value() == GnomeShell::api;
}

QString GnomeSurface::desktop() const
{
    return QStringLiteral("gnome");
}

void GnomeSurface::send()
{
    if (m_rect.isEmpty()) return;
    const QImage image = m_list->render(m_rect.size(), m_ratio);
    QDBusMessage message = GnomeShell::call(QStringLiteral("Show"));
    const QMargins shadow(ListWindow::shadow, ListWindow::shadow, ListWindow::shadow, ListWindow::shadow);
    const QRect whole = m_rect.marginsAdded(shadow);
    message << QByteArray(reinterpret_cast<const char *>(image.constBits()), image.sizeInBytes()) << image.width() << image.height()
            << int(image.bytesPerLine()) << whole.x() << whole.y() << whole.width() << whole.height();
    QDBusConnection::sessionBus().send(message);
}

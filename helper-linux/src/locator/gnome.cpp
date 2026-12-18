#include "gnome.h"
#include "../gnomeshell.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusReply>

GnomeLocator::GnomeLocator(const QString &, QObject *parent)
    : WindowLocator(parent)
{
}

bool GnomeLocator::available()
{
    const QDBusConnection bus = QDBusConnection::sessionBus();
    return bus.isConnected() && bus.interface()->isServiceRegistered(GnomeShell::service);
}

bool GnomeLocator::start()
{
    QDBusConnection bus = QDBusConnection::sessionBus();
    if (!bus.connect(GnomeShell::service, GnomeShell::path, GnomeShell::interface, QStringLiteral("WindowChanged"), this, SLOT(windowChanged(QString))))
        return false;
    const QDBusReply<QString> current = bus.call(GnomeShell::call(QStringLiteral("ActiveWindow")), QDBus::Block, 1000);
    if (current.isValid()) windowChanged(current.value());
    return true;
}

std::optional<WindowInfo> GnomeLocator::active() const
{
    return m_active;
}

void GnomeLocator::windowChanged(const QString &json)
{
    const std::optional<WindowInfo> info = windowFromJson(json);
    if (m_active == info) return;
    m_active = info;
    Q_EMIT changed();
}

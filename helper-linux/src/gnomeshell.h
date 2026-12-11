#pragma once

#include <QDBusMessage>
#include <QString>

namespace GnomeShell
{

inline const QString service = QStringLiteral("org.gnome.Shell");
inline const QString path = QStringLiteral("/org/figxit/Shell");
inline const QString interface = QStringLiteral("org.figxit.Shell");
constexpr uint api = 1;

inline QDBusMessage call(const QString &method)
{
    return QDBusMessage::createMethodCall(service, path, interface, method);
}

}

#include "kwin.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusMessage>
#include <QDBusReply>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QStandardPaths>
#include <cmath>

static const QString kwinService = QStringLiteral("org.kde.KWin");
static constexpr int timeoutMs = 1000;

static QDBusMessage callScripting(const QString &method, const QVariantList &arguments = {})
{
    QDBusMessage call = QDBusMessage::createMethodCall(kwinService, QStringLiteral("/Scripting"), QStringLiteral("org.kde.kwin.Scripting"), method);
    call.setArguments(arguments);
    return QDBusConnection::sessionBus().call(call, QDBus::Block, timeoutMs);
}

static QString writeScript(const QString &service, const QString &name)
{
    const QString dir = QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
    if (dir.isEmpty()) return {};
    QFile source(QStringLiteral(":/kwin-locator.js"));
    if (!source.open(QIODevice::ReadOnly)) return {};
    const QByteArray script = source.readAll().replace("FIGXIT_SERVICE", service.toUtf8());
    QFile file(dir + QLatin1Char('/') + name + QStringLiteral(".js"));
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate) || file.write(script) != script.size()) return {};
    return file.fileName();
}

KWinLocator::KWinLocator(QString name, QObject *parent)
    : WindowLocator(parent)
    , m_name(std::move(name))
{
}

KWinLocator::~KWinLocator()
{
    if (m_loaded) callScripting(QStringLiteral("unloadScript"), {m_name});
    if (!m_script.isEmpty()) QFile::remove(m_script);
}

bool KWinLocator::available()
{
    const QDBusConnection bus = QDBusConnection::sessionBus();
    return bus.isConnected() && bus.interface()->isServiceRegistered(kwinService);
}

bool KWinLocator::start()
{
    QDBusConnection bus = QDBusConnection::sessionBus();
    if (!bus.registerObject(QStringLiteral("/Locator"), this, QDBusConnection::ExportScriptableSlots)) return false;
    const QDBusReply<QString> owner = bus.interface()->serviceOwner(kwinService);
    if (!owner.isValid() || owner.value().isEmpty()) return false;
    m_kwin = owner.value();
    m_script = writeScript(bus.baseService(), m_name);
    if (m_script.isEmpty()) return false;
    callScripting(QStringLiteral("unloadScript"), {m_name});
    const QDBusReply<int> id = callScripting(QStringLiteral("loadScript"), {m_script, m_name});
    if (!id.isValid() || id.value() < 0) return false;
    m_loaded = true;
    callScripting(QStringLiteral("start"));
    return true;
}

bool KWinLocator::fromKWin() const
{
    return calledFromDBus() && message().service() == m_kwin;
}

std::optional<WindowInfo> KWinLocator::active() const
{
    return m_active;
}

void KWinLocator::window(const QString &json)
{
    if (!fromKWin()) return;
    const QJsonObject object = QJsonDocument::fromJson(json.toUtf8()).object();
    WindowInfo info;
    info.id = object.value(QLatin1String("id")).toString();
    info.pid = object.value(QLatin1String("pid")).toInteger();
    info.appId = object.value(QLatin1String("appId")).toString();
    info.client = QRect(std::lround(object.value(QLatin1String("x")).toDouble()),
                        std::lround(object.value(QLatin1String("y")).toDouble()),
                        std::lround(object.value(QLatin1String("width")).toDouble()),
                        std::lround(object.value(QLatin1String("height")).toDouble()));
    info.output = object.value(QLatin1String("output")).toString();
    info.scale = object.value(QLatin1String("scale")).toDouble();
    if (m_active == info) return;
    m_active = info;
    Q_EMIT changed();
}

void KWinLocator::noWindow()
{
    if (!fromKWin() || !m_active) return;
    m_active.reset();
    Q_EMIT changed();
}

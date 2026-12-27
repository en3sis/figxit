#include "hyprland.h"
#include "../hyprland.h"

#include <cstdio>

static constexpr int timeoutMs = 200;
static constexpr int followMs = 100;

static QByteArray request(const QByteArray &command)
{
    const QString path = Hyprland::socketPath(QStringLiteral(".socket.sock"));
    if (path.isEmpty()) return {};
    QLocalSocket socket;
    socket.connectToServer(path);
    if (!socket.waitForConnected(timeoutMs)) return {};
    socket.write(command);
    if (!socket.waitForBytesWritten(timeoutMs)) return {};
    QByteArray reply;
    while (socket.state() == QLocalSocket::ConnectedState && socket.waitForReadyRead(timeoutMs)) reply += socket.readAll();
    return reply + socket.readAll();
}

HyprlandLocator::HyprlandLocator(const QString &, QObject *parent)
    : WindowLocator(parent)
{
    m_refresh.setSingleShot(true);
    m_refresh.setInterval(0);
    connect(&m_refresh, &QTimer::timeout, this, &HyprlandLocator::refresh);
    m_follow.setInterval(followMs);
    connect(&m_follow, &QTimer::timeout, this, &HyprlandLocator::refresh);
    connect(&m_events, &QLocalSocket::readyRead, this, &HyprlandLocator::read);
}

bool HyprlandLocator::available()
{
    return !Hyprland::socketPath(QStringLiteral(".socket2.sock")).isEmpty();
}

bool HyprlandLocator::start()
{
    m_events.connectToServer(Hyprland::socketPath(QStringLiteral(".socket2.sock")), QIODevice::ReadOnly);
    if (!m_events.waitForConnected(timeoutMs * 5)) return false;
    readMonitors();
    quietLayer();
    m_active = query();
    return true;
}

std::optional<WindowInfo> HyprlandLocator::active() const
{
    m_active = query();
    return m_active;
}

void HyprlandLocator::follow(bool on)
{
    if (on) m_follow.start();
    else m_follow.stop();
}

std::optional<WindowInfo> HyprlandLocator::query() const
{
    return Hyprland::windowFrom(request(QByteArrayLiteral("j/activewindow")), m_monitors);
}

void HyprlandLocator::readMonitors()
{
    const QByteArray monitors = request(QByteArrayLiteral("j/monitors"));
    if (!monitors.isEmpty()) m_monitors = monitors;
}

void HyprlandLocator::quietLayer()
{
    static const bool debugging = qEnvironmentVariableIntValue("FIGXIT_DEBUG") > 0;
    for (const QByteArray &rule : {QByteArrayLiteral(R"(eval hl.layer_rule({ name = "figxit", match = { namespace = "^(figxit)$" }, no_anim = true }))"),
                                   QByteArrayLiteral("keyword layerrule no_anim on, match:namespace ^(figxit)$"), QByteArrayLiteral("keyword layerrule noanim, ^(figxit)$")}) {
        const QByteArray reply = request(rule).trimmed();
        if (debugging) std::fprintf(stderr, "hyprland layerrule %s: %s\n", rule.constData(), reply.constData());
        if (reply == "ok") return;
    }
}

void HyprlandLocator::read()
{
    m_pending += m_events.readAll();
    qsizetype end;
    bool moved = false;
    while ((end = m_pending.indexOf('\n')) >= 0) {
        const QByteArray event = m_pending.left(end);
        m_pending.remove(0, end + 1);
        if (event.startsWith("monitor") || event.startsWith("configreloaded")) readMonitors();
        if (event.startsWith("configreloaded")) quietLayer();
        moved = moved || Hyprland::movesWindows(event);
    }
    if (moved) m_refresh.start();
}

void HyprlandLocator::refresh()
{
    const std::optional<WindowInfo> before = m_active;
    if (active() != before) Q_EMIT changed();
}

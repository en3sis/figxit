#include "owners.h"

#include <QFile>
#include <QString>

constexpr int deepest = 64;

static qint64 parentOf(qint64 pid)
{
    QFile stat(QStringLiteral("/proc/%1/stat").arg(pid));
    if (!stat.open(QIODevice::ReadOnly)) return 0;
    const QByteArray line = stat.readAll();
    const QList<QByteArray> fields = line.mid(line.lastIndexOf(')') + 2).split(' ');
    return fields.size() > 1 ? fields.at(1).toLongLong() : 0;
}

void WindowOwners::saw(qint64 pid)
{
    if (pid <= 0 || m_pids.contains(pid)) return;
    m_pids.removeIf([](qint64 known) { return !QFile::exists(QStringLiteral("/proc/%1").arg(known)); });
    m_pids.insert(pid);
}

bool WindowOwners::elsewhere(qint64 shell, qint64 active) const
{
    qint64 pid = shell;
    for (int step = 0; step < deepest && pid > 1; ++step, pid = parentOf(pid)) {
        if (pid == active) return false;
        if (m_pids.contains(pid)) return true;
    }
    return false;
}

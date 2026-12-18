#pragma once

#include <QSet>

class WindowOwners
{
public:
    void saw(qint64 pid);
    bool elsewhere(qint64 shell, qint64 active) const;

private:
    QSet<qint64> m_pids;
};

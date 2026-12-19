#include "updater.h"

#include <QRegularExpression>
#include <QStandardPaths>

Updater::Updater(QString engine, Preferences *preferences, QObject *parent)
    : QObject(parent)
    , m_engine(std::move(engine))
    , m_preferences(preferences)
{
    m_timer.setInterval(std::chrono::hours(1));
    connect(&m_timer, &QTimer::timeout, this, &Updater::checkIfDue);
}

void Updater::start()
{
    m_timer.start();
    QTimer::singleShot(std::chrono::minutes(1), this, &Updater::checkIfDue);
}

void Updater::checkIfDue()
{
    if (!m_preferences->checksUpdates()) return;
    const QDateTime last = m_preferences->lastUpdateCheck();
    if (last.isValid() && last.secsTo(QDateTime::currentDateTimeUtc()) < 24 * 60 * 60) return;
    check(false);
}

void Updater::check(bool manual)
{
    if (m_process) return;
    m_process = new QProcess(this);
    m_process->setStandardInputFile(QProcess::nullDevice());
    connect(m_process, &QProcess::finished, this, [this, manual](int code, QProcess::ExitStatus status) {
        const QString output = QString::fromUtf8(m_process->readAllStandardOutput()).trimmed();
        m_process->deleteLater();
        m_process = nullptr;
        if (status != QProcess::NormalExit || code != 0) {
            Q_EMIT failed(manual);
            return;
        }
        m_preferences->setLastUpdateCheck(QDateTime::currentDateTimeUtc());
        if (QRegularExpression(QStringLiteral("^\\d+\\.\\d+\\.\\d+$")).match(output).hasMatch()) {
            m_available = output;
            Q_EMIT found(output, manual);
        } else {
            Q_EMIT upToDate(manual);
        }
    });
    connect(m_process, &QProcess::errorOccurred, this, [this, manual](QProcess::ProcessError error) {
        if (error != QProcess::FailedToStart) return;
        m_process->deleteLater();
        m_process = nullptr;
        Q_EMIT failed(manual);
    });
    QTimer::singleShot(std::chrono::seconds(60), m_process, &QProcess::kill);
    QStringList arguments{QStringLiteral("update"), QStringLiteral("--check")};
    if (!manual) arguments << QStringLiteral("--scheduled");
    m_process->start(m_engine, arguments);
}

bool Updater::install()
{
    const QString runner = QStandardPaths::findExecutable(QStringLiteral("systemd-run"));
    if (runner.isEmpty()) return QProcess::startDetached(m_engine, {QStringLiteral("update")});
    return QProcess::startDetached(runner, {QStringLiteral("--user"), QStringLiteral("--collect"), QStringLiteral("--quiet"), QStringLiteral("--unit=figxit-update"), m_engine, QStringLiteral("update")});
}

QString Updater::available() const
{
    return m_available;
}

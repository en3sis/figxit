#pragma once

#include "preferences.h"

#include <QObject>
#include <QProcess>
#include <QTimer>

class Updater : public QObject
{
    Q_OBJECT

public:
    Updater(QString engine, Preferences *preferences, QObject *parent = nullptr);

    void start();
    void checkIfDue();
    void check(bool manual);
    bool install();
    QString available() const;

Q_SIGNALS:
    void found(const QString &version, bool manual);
    void upToDate(bool manual);
    void failed(bool manual);

private:
    QString m_engine;
    Preferences *m_preferences;
    QTimer m_timer;
    QProcess *m_process = nullptr;
    QString m_available;
};

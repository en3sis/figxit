#include "../src/updater.h"

#include <QFile>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTest>

class UpdaterTest : public QObject
{
    Q_OBJECT

private:
    QTemporaryDir m_dir;

    QString engine(const QByteArray &reply) const
    {
        const QString path = m_dir.filePath(QStringLiteral("figxit-engine"));
        QFile file(path);
        if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) return {};
        file.write("#!/bin/sh\n[ \"$1 $2\" = \"update --check\" ] || exit 9\necho " + reply + "\necho run >> \"$(dirname \"$0\")/runs\"\n");
        file.close();
        file.setPermissions(file.permissions() | QFileDevice::ExeOwner);
        return path;
    }

    int runs() const
    {
        QFile file(m_dir.filePath(QStringLiteral("runs")));
        return file.open(QIODevice::ReadOnly) ? file.readAll().count('\n') : 0;
    }

    PreferencePaths paths() const
    {
        return {m_dir.filePath(QStringLiteral("config")), m_dir.filePath(QStringLiteral("state")), m_dir.filePath(QStringLiteral("autostart"))};
    }

private Q_SLOTS:
    void init()
    {
        QDir(m_dir.path()).removeRecursively();
        QDir().mkpath(m_dir.path());
    }

    void aDueCheckOffersTheNewerVersionAndWaitsADay()
    {
        Preferences preferences(paths());
        Updater updater(engine("0.9.0"), &preferences);
        QSignalSpy found(&updater, &Updater::found);
        updater.checkIfDue();
        QVERIFY(found.wait());
        QCOMPARE(found.at(0).at(0).toString(), QStringLiteral("0.9.0"));
        QCOMPARE(updater.available(), QStringLiteral("0.9.0"));
        updater.checkIfDue();
        QTest::qWait(300);
        QCOMPARE(runs(), 1);
    }

    void noCheckWhenTurnedOff()
    {
        Preferences preferences(paths());
        preferences.setChecksUpdates(false);
        Updater updater(engine("0.9.0"), &preferences);
        updater.checkIfDue();
        QTest::qWait(300);
        QCOMPARE(runs(), 0);
    }

    void emptyReplyMeansUpToDate()
    {
        Preferences preferences(paths());
        Updater updater(engine(""), &preferences);
        QSignalSpy current(&updater, &Updater::upToDate);
        updater.check(true);
        QVERIFY(current.wait());
        QCOMPARE(current.at(0).at(0).toBool(), true);
        QVERIFY(updater.available().isEmpty());
    }
};

QTEST_GUILESS_MAIN(UpdaterTest)

#include "updater_test.moc"

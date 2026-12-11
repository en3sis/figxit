#include "../src/preferences.h"

#include <QFile>
#include <QTemporaryDir>
#include <QTest>

class PreferencesTest : public QObject
{
    Q_OBJECT

private:
    QTemporaryDir m_dir;

    PreferencePaths paths() const
    {
        return {m_dir.filePath(QStringLiteral("config")), m_dir.filePath(QStringLiteral("state")), m_dir.filePath(QStringLiteral("autostart"))};
    }

private Q_SLOTS:
    void init()
    {
        QVERIFY(m_dir.isValid());
        QDir(m_dir.path()).removeRecursively();
        QDir().mkpath(m_dir.path());
    }

    void defaultsAndChangesLastAcrossRestarts()
    {
        Preferences fresh(paths());
        QCOMPARE(fresh.theme(), Theme::System);
        QVERIFY(!fresh.compact());
        QVERIFY(fresh.tray());
        QVERIFY(fresh.checksUpdates());
        fresh.setTheme(Theme::Dark);
        fresh.setCompact(true);
        fresh.setTray(false);
        Preferences again(paths());
        QCOMPARE(again.theme(), Theme::Dark);
        QVERIFY(again.compact());
        QVERIFY(!again.tray());
    }

    void enterUsesTheFlagFileTheEngineReads()
    {
        Preferences preferences(paths());
        const QString flag = m_dir.filePath(QStringLiteral("state/enter-inserts"));
        QVERIFY(preferences.enterRuns());
        preferences.setEnterRuns(false);
        QVERIFY(QFile::exists(flag));
        QVERIFY(!preferences.enterRuns());
        preferences.setEnterRuns(true);
        QVERIFY(!QFile::exists(flag));
    }

    void startAtLoginWritesAnAutostartEntryThatRunsStart()
    {
        Preferences preferences(paths());
        const QString engine = QStringLiteral("/home/a b/$x/figxit-engine");
        QVERIFY(preferences.setStartsAtLogin(true, engine));
        QVERIFY(preferences.startsAtLogin());
        QFile entry(m_dir.filePath(QStringLiteral("autostart/figxit.desktop")));
        QVERIFY(entry.open(QIODevice::ReadOnly));
        const QString text = QString::fromUtf8(entry.readAll());
        QVERIFY(text.startsWith(QLatin1String("[Desktop Entry]\n")));
        QVERIFY2(text.contains(QLatin1String("\nExec=\"/home/a b/\\\\$x/figxit-engine\" start\n")), qPrintable(text));
        QVERIFY(preferences.setStartsAtLogin(false, engine));
        QVERIFY(!preferences.startsAtLogin());
        QVERIFY(preferences.setStartsAtLogin(false, engine));
    }
};

QTEST_GUILESS_MAIN(PreferencesTest)

#include "preferences_test.moc"

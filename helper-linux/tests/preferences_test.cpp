#include "../src/preferences.h"

#include <QFile>
#include <QTemporaryDir>
#include <QTest>

class PreferencesTest : public QObject
{
    Q_OBJECT

private Q_SLOTS:
    void defaultsWithNoFile()
    {
        QTemporaryDir dir;
        Preferences fresh(dir.path());
        QCOMPARE(fresh.theme(), Theme::System);
        QVERIFY(!fresh.compact());
    }

    void readsThemeAndCompactFromHelperConf()
    {
        QTemporaryDir dir;
        QFile file(dir.filePath(QStringLiteral("helper.conf")));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("[General]\ntheme=dark\ncompact=true\n");
        file.close();
        Preferences preferences(dir.path());
        QCOMPARE(preferences.theme(), Theme::Dark);
        QVERIFY(preferences.compact());
    }
};

QTEST_GUILESS_MAIN(PreferencesTest)

#include "preferences_test.moc"

#include "../src/preferences.h"

#include <QFile>
#include <QTemporaryDir>
#include <QTest>

class PreferencesTest : public QObject
{
    Q_OBJECT

    static QString write(const QTemporaryDir &dir, const QString &name, const QByteArray &text)
    {
        QFile file(dir.filePath(name));
        if (file.open(QIODevice::WriteOnly)) file.write(text);
        return file.fileName();
    }

private Q_SLOTS:
    void defaultsWithNoFile()
    {
        QTemporaryDir dir;
        Preferences fresh({dir.filePath(QStringLiteral("config"))});
        QCOMPARE(fresh.theme(), Theme::System);
        QVERIFY(!fresh.compact());
    }

    void readsTheConfigThatFigxitConfigWrites()
    {
        QTemporaryDir dir;
        const QString system = write(dir, QStringLiteral("system"), "popup-theme = light\ncompact = on\n");
        const QString user = write(dir, QStringLiteral("config"), "ui = ide\npopup-theme = dark # mine\n");
        Preferences preferences({system, user});
        QCOMPARE(preferences.theme(), Theme::Dark);
        QVERIFY(preferences.compact());
    }

    void aValueThatIsNotValidIsIgnored()
    {
        QTemporaryDir dir;
        Preferences preferences({write(dir, QStringLiteral("config"), "popup-theme = dark\npopup-theme = blue\n")});
        QCOMPARE(preferences.theme(), Theme::Dark);
    }
};

QTEST_GUILESS_MAIN(PreferencesTest)

#include "preferences_test.moc"

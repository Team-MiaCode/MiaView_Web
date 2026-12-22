#include "preferences-bridge.h"
#if !defined(MIAVIEW_PREVIEW_ONLY)
#include "app/ui/preferences/AppBackgroundSettings.h"
#endif
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>

using namespace miacode::preview::scene;
namespace {
const QStringList fontAreas{"chart_info", "timestamp", "center_display", "object_stats", "debug_info"};
}

#if !defined(MIAVIEW_PREVIEW_ONLY)
QJsonObject webBackgroundSettings(const QJsonObject& values) {
    using namespace miacode::ui;
    QJsonObject source{{"enabled", values.value("enabled")}, {"image_path", values.value("imagePath")},
        {"size_mode", values.value("sizeMode")}, {"position", values.value("position")}};
    if (values.contains("opacity")) source.insert("opacity", values.value("opacity"));
    if (values.contains("blur")) source.insert("blur", values.value("blur"));
    auto overlays = values.value("overlays").toObject();
    if (values.contains("panelAlpha")) overlays.insert("panel", values.value("panelAlpha"));
    source.insert("overlay_alpha", overlays);
    const auto normalized = appBackgroundSettingsFromJson(source);
    return {{"enabled", normalized.enabled}, {"imagePath", normalized.imagePath}, {"opacity", normalized.opacity},
        {"blur", normalized.blur}, {"panelAlpha", normalized.overlays.panelAlpha},
        {"sizeMode", appBackgroundSizeModeToken(normalized.sizeMode)}, {"position", appBackgroundPositionToken(normalized.position)},
        {"overlays", appBackgroundSettingsToJson(normalized).value("overlay_alpha")}};
}
#endif

QJsonObject webImportFont(const QByteArray& bytes, const QString& name) {
    const auto suffix = QFileInfo(name).suffix().toLower();
    if (suffix != "ttf" && suffix != "otf") return {{"error", "请选择 TTF 或 OTF 字体"}};
    const auto hash = QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
    const QString path = "/web-fonts/" + hash + (bytes.startsWith("OTTO") ? ".otf" : ".ttf");
    QFile file(path);
    if (!file.exists()) {
        if (!QDir().mkpath("/web-fonts") || !file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size())
            return {{"error", "字体写入失败"}};
        file.close();
    }
    const auto family = previewHudFontFamilyForFile(path);
    if (family.isEmpty()) { webRemoveFont(path); return {{"error", "字体解码失败"}}; }
    return {{"path", path}, {"family", family}, {"sha256", hash}};
}

bool webRemoveFont(const QString& path) {
    static const QRegularExpression font(QStringLiteral("^/web-fonts/[a-f0-9]{64}\\.(ttf|otf)$"));
    if (!font.match(path).hasMatch()) return false;
    QFile file(path);
    if (file.exists() && !file.remove()) return false;
    webReleaseHudFont(path);
    return true;
}

QJsonObject webHudFontPaths(const PreviewHudFontSettings& settings) {
    QJsonObject result;
    for (int index = 0; index < fontAreas.size(); ++index) result.insert(fontAreas[index], settings.paths[index]);
    return result;
}

bool webSetHudFontPaths(const QJsonObject& values, PreviewHudFontSettings& settings, QString& error) {
    auto next = settings;
    for (auto item = values.begin(); item != values.end(); ++item) {
        const auto index = fontAreas.indexOf(item.key());
        if (index < 0 || !item.value().isString()) { error = "HUD 字体区域或路径无效"; return false; }
        const auto path = item.value().toString();
        if (!path.isEmpty() && previewHudFontFamilyForFile(path).isEmpty()) { error = "请导入 HUD 字体"; return false; }
        next.paths[index] = path;
    }
    settings = next;
    return true;
}

process.env.TERM = "xterm-256color";
process.env.FIGXIT_UI = "popup";
process.env.FIGXIT_BASE_URL = "http://127.0.0.1:9";
process.env.FIGXIT_CONFIG = "/nonexistent/config";
process.env.FIGXIT_SYSTEM_CONFIG = "/nonexistent/system-config";
process.env.FIGXIT_EARLIER_APP = "/nonexistent/dev.figxit.helper.plist";
if (!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) process.env.WAYLAND_DISPLAY = "figxit-test";

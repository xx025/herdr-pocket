'use strict';

// This script must run even on the original Android 9 WebView, before xterm loads.
var locale;
var ui;

function readLanguage() {
    locale = JSON.parse(window.Pocket.language());
    ui = locale.messages;
    document.documentElement.lang = locale.tag;
}

function formatText(template, values) {
    return template.replace(/\{(\w+)\}/g, function (placeholder, name) {
        return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : placeholder;
    });
}

readLanguage();
document.querySelectorAll('.webview-update [data-text]').forEach(function (element) {
    element.textContent = ui[element.dataset.text];
});

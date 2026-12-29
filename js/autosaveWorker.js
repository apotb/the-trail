importScripts('libs/lz-string.js');

onmessage = function(e) {
    postMessage(LZString.compressToBase64(e.data));
};

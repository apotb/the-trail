#!/bin/bash
cd "$(dirname "$0")" || exit 1

if [ -f "../js/server.js" ]; then
    cd ..
elif [ -f "The Trail.app/Contents/Resources/app.nw/js/server.js" ]; then
    cd "The Trail.app/Contents/Resources/app.nw"
else
    echo "Could not find js/server.js."
    echo
    read -n 1 -s -r -p "Press any key to close..."
    echo
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Node.js is required to host a server."
    echo "Install it from https://nodejs.org/ and try again."
    echo
    read -n 1 -s -r -p "Press any key to close..."
    echo
    exit 1
fi

echo "Starting The Trail server"
node js/server.js
status=$?
echo
read -n 1 -s -r -p "Press any key to close..."
echo
exit $status

#!/bin/bash
cd "$(dirname "$0")" || exit 1

if [ -f "../js/server.js" ]; then
    cd ..
    server_js="js/server.js"
elif [ -f "www/js/server.js" ]; then
    server_js="www/js/server.js"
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
node "$server_js"
status=$?
echo
read -n 1 -s -r -p "Press any key to close..."
echo
exit $status

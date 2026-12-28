#!/usr/bin/env node

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

// CONFIGURATION

const config_path = path.join(__dirname, 'config.json')
const config = JSON.parse(fs.readFileSync(config_path))
const minify = config['pre-commit'].minify;
const bestiaryWarnings = config['pre-commit'].bestiaryWarnings !== false;

// JSON EDITING/PRETTYIFYING

const data_directory = path.join(config.deployment.extraPath, 'data')
const indent = minify ? 0 : 2;
try {
    fs.readdir(`${data_directory}`, function (err, files) {
        // Error handling
        if (err || files.length <= 0) {
            console.error(err)
            process.exit(1)
        }

        // Every file except Animations.json: Pretty the JSON, and write it back
        let command = ''
        files.forEach(file => {
            const filePath = `${data_directory}/${file}`
            if (fs.statSync(filePath).isDirectory()) return // Ignore directories
            if (path.extname(`${file}`).toLowerCase() !== '.json') return // Ignore non JSON files
            const json = fs.readFileSync(filePath, 'utf8')
            if (`${file}` !== "Animations.json") fs.writeFileSync(filePath, JSON.stringify(JSON.parse(json), null, indent))
            command += ` ${filePath}`
        })

        // System.json: versionId and editMapId constants
        let system = JSON.parse(fs.readFileSync(`${data_directory}/System.json`))
        system.versionId = 0
        system.editMapId = 8
        fs.writeFileSync(`${data_directory}/System.json`, JSON.stringify(system, null, indent))

        // MapInfos.json: all scrollX and scrollY values set to 0
        let maps = JSON.parse(fs.readFileSync(`${data_directory}/MapInfos.json`))
        for (i = 1; i < maps.length; i++) {
            if (maps[i] !== null) {
                if (i === 8) { // The Overworld
                    maps[i].scrollX = 3360
                    maps[i].scrollY = 3360
                } else {
                    maps[i].scrollX = 0
                    maps[i].scrollY = 0
                }
            }
        }
        fs.writeFileSync(`${data_directory}/MapInfos.json`, JSON.stringify(maps, null, indent))

        // Armors.json: setting all state resistances to "value": 2 in order to work correctly
        let armors = JSON.parse(fs.readFileSync(`${data_directory}/Armors.json`))
        for (i = 1; i < armors.length; i++) {
            if (armors[i].traits.length > 0) {
                for (j = 0; j < armors[i].traits.length; j++) {
                    if (armors[i].traits[j].code === 14) armors[i].traits[j].value = 2
                }
            }
        }
        fs.writeFileSync(`${data_directory}/Armors.json`, JSON.stringify(armors, null, indent))

        // Enemies.json: resetting the default dropItems array used by RMMV, since item drops are processed by notetags instead
        let enemies = JSON.parse(fs.readFileSync(`${data_directory}/Enemies.json`))
        for (i = 1; i < enemies.length; i++) {
            enemies[i].dropItems = []
        }
        fs.writeFileSync(`${data_directory}/Enemies.json`, JSON.stringify(enemies, null, indent))

        // Tilesets.json: information below
        let tilesets = JSON.parse(fs.readFileSync(`${data_directory}/Tilesets.json`))
        tilesets = tilesetFunction(tilesets)
        fs.writeFileSync(`${data_directory}/Tilesets.json`, JSON.stringify(tilesets, null, indent))

        warnBestiaryErrors()
    })
} catch (err) {
    console.error(err)
    process.exit(1)
}

function warnBestiaryErrors() {
    if (!bestiaryWarnings) return
    if (config.deployment.extraPath) return
    try {
        const { bestiaryWarnings: collectBestiaryWarnings } = require('../tools/bestiary-editor/server.js')
        const warnings = collectBestiaryWarnings()
        if (!warnings.length) return
        const lines = [
            '',
            'WARNING: Bestiary has errors on ' + warnings.length + ' non-hidden ' + (warnings.length === 1 ? 'entry' : 'entries') + ':'
        ]
        warnings.forEach(entry => {
            lines.push('  #' + entry.id + ' ' + entry.name + ': ' + entry.issues.join(', '))
        })
        printBestiaryWarning('\x1b[31m' + lines.join('\n') + '\x1b[0m\n')
    } catch (err) {
        printBestiaryWarning('\x1b[31mWARNING: Could not check bestiary entries: ' + err.message + '\x1b[0m\n')
    }
}

function printBestiaryWarning(text) {
    if (!process.env.GIT_INDEX_FILE) {
        process.stdout.write(text)
        return
    }

    try {
        const { findGitPids } = require('./print-after-git.js')
        const gitPids = findGitPids(process.ppid)
        const warningFile = path.join(os.tmpdir(), 'trail-bestiary-warning-' + process.pid + '.txt')
        fs.writeFileSync(warningFile, text)
        const child = spawn(process.execPath, [path.join(__dirname, 'print-after-git.js'), warningFile].concat(gitPids), {
            detached: true,
            stdio: 'inherit',
            windowsHide: true
        })
        child.on('error', function () {
            try { fs.unlinkSync(warningFile) } catch (err) {}
            process.stdout.write(text)
        })
        child.unref()
    } catch (err) {
        process.stdout.write(text)
    }
}

// TILESETS

// Lower limits
// B tiles range from 0 - 255
// E tiles range from 768 - 1023, but 1024 - 1535 is unused data
// Etc.
const B  = 0      //      0-255:  B
const C  = 256    //    256-511:  C
const D  = 512    //    512-767:  D
const E  = 768    //   768-1023:  E
const X1 = 1024   //  1024-1535:  Nothing
const A5 = 1536   //  1536-1663:  A5
const X2 = 1664   //  1664-2047:  Nothing
const A1 = 2048   //  2048-3583:  A1
const A2 = 3584   //  3584-5119:  A2
const A3 = 5120   //  5120-6655:  A3
const A4 = 6656   //  6656-8191:  A4
const X3 = 8192   //       8192:  13-bit integer limit

//  Template object = {
//      parent: ID of template tileset
//      children: [
//          Child tileset ID #1,
//          Child tileset ID #2,
//          ...,
//      ]
//  }

const outside = {
    parent: 2,
    children: [
        7,
        8,
        9,
        11,
        12,
        16
    ]
}

const inside = {
    parent: 3,
    children: [
        13
    ]
}


const dungeon = {
    parent: 4,
    children: [
        10
    ]
}

function tilesetFunction(tilesets) {
    function fixFlags(obj) {
        obj.children.forEach(child => {
            flags = tilesets[child].flags
            for (i = 0; i < X3; i++) {
                if (i < E || i >= A5) flags[i] = tilesets[obj.parent].flags[i]
            }
        })
    }

    fixFlags(outside)
    fixFlags(inside)
    fixFlags(dungeon)

    // Copy flags from Dungeon B to Inside E
    flags = tilesets[3].flags
    for (i = E; i < X1; i++) {
        flags[i] = tilesets[4].flags[i - E]
    }

    // Copy D flags (Custom) to all non-ToB/WaC tilesets, based off tileset 2
    flags = tilesets[2].flags
    for (i = 1; i < tilesets.length; i++) {
        if (tilesets[i].name.startsWith('ToB') ||
            tilesets[i].name.startsWith('WaC') ||
            tilesets[i].name.startsWith('DTR')) continue;
        for (j = D; j < E; j++) {
            tilesets[i].flags[j] = flags[j];
        }
    }

    return tilesets
}

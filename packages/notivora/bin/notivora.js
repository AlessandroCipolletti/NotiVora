#!/usr/bin/env node

const helpText = `Usage: notivora <command> [--json]

Self-hosted notification SDK. No NotiVora account and no hosted control plane.

Commands:
  inspect     Inspect the host package.json
  init        Plan or write host files for a preset
  doctor      Check configuration
  manifest    Print the capability manifest
  features    List or change selected features
  migrate     Create tables for the selected features
  dispatch    Send due deliveries

These commands are listed for later steps. This build only prints help.

Options:
  --help      Show this help and exit 0
`

const args = process.argv.slice(2)
const wantsHelp = args.length === 0 || args[0] === '--help' || args[0] === '-h'

if (wantsHelp) {
  process.stdout.write(helpText)
  process.exit(0)
}

process.stderr.write(`Unknown command: ${args[0]}\n`)
process.stderr.write(helpText)
process.exit(1)

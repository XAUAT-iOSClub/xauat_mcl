// Integration boundary, intentionally without network calls or credentials handling.
// Replace this adapter only as part of an explicitly requested release integration.
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--help') {
  console.log('Publication adapters are not connected. See docs/release/README.md.')
  console.log('Planned interface: --check-ready OR --channel downloader|github --plan <json>')
} else {
  console.error('RELEASE_NOT_READY: framework only; no artifacts were uploaded or published.')
  console.error('Signing, artifact verification and channel recovery must be integrated first.')
  console.error('See docs/release/README.md and docs/release/downloader.md.')
  process.exitCode = 1
}

export default [{
  id: 'smoke-first-note', area: 'smoke',
  async run(world, record) {
    const page = await world.open()
    record('empty', await world.screen())
    await page.getByRole('button', { name: 'Add note' }).first().click()
    await world.advance()
    record('note', await world.screen())
    record('live-status', await world.cli(['status']))
    await world.close()
    record('closed-status', await world.cli(['status']))
    record('profile', world.dump())
    record('network', world.network)
  },
}]

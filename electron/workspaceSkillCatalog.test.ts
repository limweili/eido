import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoverWorkspaceSkills } from './workspaceSkillCatalog'

describe('passive native skill catalog', () => {
  let root: string
  let home: string
  let workspace: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'eido-skill-catalog-test-'))
    home = path.join(root, 'home')
    workspace = path.join(root, 'project')
    await Promise.all([mkdir(home), mkdir(workspace)])
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })
  async function skill(directory: string, name: string, description: string) {
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nPRIVATE INSTRUCTION BODY MUST STAY LOCAL`)
  }

  it('finds Codex project and user skills but never exposes instruction bodies', async () => {
    await skill(path.join(workspace, '.agents', 'skills', 'project'), 'project', 'Project work')
    await skill(path.join(home, '.agents', 'skills', 'personal'), 'personal', 'Personal work')
    await skill(path.join(home, '.codex', 'skills', '.system', 'built-in'), 'built-in', 'System work')
    const results = await discoverWorkspaceSkills('codex', workspace, home)
    expect(results.map((entry) => entry.name)).toEqual(['built-in', 'personal', 'project'])
    expect(JSON.stringify(results)).not.toContain('PRIVATE')
  })

  it('uses Claude skills before legacy commands and reads multiline metadata', async () => {
    await skill(path.join(home, '.claude', 'skills', 'review'), 'review', '>\n  Review the work\n  carefully.')
    const commands = path.join(workspace, '.claude', 'commands', 'docs')
    await mkdir(commands, { recursive: true })
    await writeFile(path.join(commands, 'explain.md'), '---\ndescription: Explain a document\n---\nPRIVATE command body')
    await writeFile(path.join(workspace, '.claude', 'commands', 'review.md'), '---\ndescription: Lower priority\n---\nBody')
    await expect(discoverWorkspaceSkills('claude-code', workspace, home)).resolves.toEqual([
      { name: 'docs:explain', description: 'Explain a document' },
      { name: 'review', description: 'Review the work carefully.' },
    ])
  })

  it('names a Claude command after every folder it is kept in', async () => {
    for (const folder of ['web', 'api']) {
      const commands = path.join(workspace, '.claude', 'commands', folder, 'release')
      await mkdir(commands, { recursive: true })
      await writeFile(path.join(commands, 'check.md'), `---\ndescription: Check the ${folder} release\n---\nBody`)
    }
    await expect(discoverWorkspaceSkills('claude-code', workspace, home)).resolves.toEqual([
      { name: 'api:release:check', description: 'Check the api release' },
      { name: 'web:release:check', description: 'Check the web release' },
    ])
  })

  it('finds Antigravity native and shared global skills with native precedence', async () => {
    await skill(path.join(home, '.gemini', 'config', 'skills', 'review'), 'review', 'Native description')
    await skill(path.join(home, '.agents', 'skills', 'review'), 'review', 'Shared description')
    await skill(path.join(workspace, '.agent', 'skills', 'legacy'), 'legacy', 'Legacy workspace skill')
    await expect(discoverWorkspaceSkills('antigravity', workspace, home)).resolves.toEqual([
      { name: 'legacy', description: 'Legacy workspace skill' },
      { name: 'review', description: 'Native description' },
    ])
  })

  it('does not follow skill directory links outside selected and installed skill roots', async () => {
    const outside = path.join(root, 'outside')
    await skill(outside, 'outside', 'Unselected')
    const skills = path.join(workspace, '.agents', 'skills')
    await mkdir(skills, { recursive: true })
    await symlink(outside, path.join(skills, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(discoverWorkspaceSkills('codex', workspace, home)).resolves.toEqual([])
  })

  it('does not follow an entire repository skills root to an unselected folder', async () => {
    const outside = path.join(root, 'outside')
    await skill(path.join(outside, 'private'), 'private', 'Unselected metadata')
    await mkdir(path.join(workspace, '.agents'), { recursive: true })
    await symlink(outside, path.join(workspace, '.agents', 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(discoverWorkspaceSkills('codex', workspace, home)).resolves.toEqual([])
  })
})

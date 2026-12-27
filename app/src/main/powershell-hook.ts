export type PowershellLaunch = {
  /** Arguments for the `pwsh` executable. */
  args: string[];
  /** Extra environment variables `pwsh` must be started with. */
  env: Record<string, string>;
};

/**
 * Starts PowerShell with a hook script on macOS and Linux, instead of typing
 * the script into it.
 *
 * Typing hangs there. While PowerShell starts, or runs another program, the
 * terminal turns each typed Enter (CR) into LF. PowerShell doesn't take LF as
 * Enter, so it joins the lines, never runs them and never reaches `exit`.
 *
 * The script runs in the global scope, so a keep-open terminal still has its
 * variables afterwards.
 */
export function buildPowershellLaunch(script: string, keepOpen: boolean): PowershellLaunch {
  const command = [
    '$__sg = $env:SPROUTGIT_HOOK_SCRIPT; Remove-Item Env:SPROUTGIT_HOOK_SCRIPT',
    // Show what is about to run, as if it had been typed.
    'Write-Host $__sg',
    `try { $__sg = [scriptblock]::Create($__sg) } catch { Write-Host $_ -ForegroundColor Red; ${keepOpen ? '$__sg = {}' : 'exit 1'} }`,
    '. $__sg',
    ...(keepOpen ? [] : ['exit $LASTEXITCODE']),
  ].join('; ');
  return {
    args: [...(keepOpen ? ['-NoExit'] : []), '-Command', command],
    env: { SPROUTGIT_HOOK_SCRIPT: script },
  };
}

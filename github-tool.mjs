export const githubTool = {
  type: 'function',
  function: {
    name: 'github_read_repository',
    description: 'Read the description, default branch, license, stars, and homepage of a public GitHub repository.',
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$' },
        repository: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,100}$', not: { enum: ['.', '..'] } }
      },
      required: ['owner', 'repository'],
      additionalProperties: false
    }
  }
};

export async function readGitHub({ owner, repository }, signal) {
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch('https://api.github.com/repos/' + owner + '/' + repository, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'gemma-harness' },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '.');
  const info = await response.json();
  if (info.private) throw new Error('This tool reads public repositories.');
  return {
    data: {
      url: info.html_url, name: info.full_name, description: info.description, homepage: info.homepage,
      defaultBranch: info.default_branch, stars: info.stargazers_count, license: info.license?.spdx_id
    }
  };
}


# Publish to npm

## Publish an update

1. Push to `main` with Conventional Commit messages. `fix:` makes a patch release, `feat:` a minor release, and `!` a breaking change. Before 1.0, a breaking change bumps the minor version.
2. Review the release PR that Release Please opens.
3. Merge the release PR. The `publish.yml` workflow tags the release, runs the type check and tests, and publishes to npm.
4. Check the published version:

   ```sh
	npm view @thgilciffart/pi-qol version --registry=https://registry.npmjs.org/
   ```

5. Install it with `pi install npm:@thgilciffart/pi-qol` and run `/reload` in Pi.

## Set up trusted publishing

In the npm package settings, add a GitHub Actions trusted publisher:

- Organization or user: `thgilciffart`
- Repository: `pi-qol`
- Workflow filename: `publish.yml`
- Environment name: blank
- Allow `npm publish`: on

In the repository's Actions settings, let GitHub Actions create pull requests. No npm token is needed.

A new trusted publisher must publish once within two days. If it expires, delete it, add it again, and rerun the workflow. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).

## Retry a failed publish

Rerun the failed job, or run `publish.yml` by hand on the release tag. A published version cannot change, so ship fixes in a new release.

## Check the package locally

With Bun 1.4.5:

```sh
	bun install --frozen-lockfile
	bun run check
	bun test
	bun pm pack --dry-run
```

`publish.yml` installs and tests with Bun, then runs `npm publish` because Bun does not yet support npm OIDC trusted publishing.

## Pi package catalog

`package.json` must keep `pi-package` in `keywords`, and `pi.extensions` must point to `./index.ts`. The package shows up in the [Pi package catalog](https://pi.dev/packages) some time after npm publishes it.

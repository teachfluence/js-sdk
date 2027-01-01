# Changelog

All notable changes to `@teachfluence/sdk` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
package follows [Semantic Versioning](https://semver.org/).

## [0.16.0]

### Added

- `client.site`, the short path for a site bundle we serve (`transport: 'proxy'`):
  `viewer()` answers `{ isSignedIn: false }` for a visitor who is not signed in,
  and otherwise only the name, avatar and pseudonym `viewerSession` returns.
  `enrollments()` lists the signed-in student's course terms with their course,
  access source, access end and progress (new `SdkViewerCourseAccess`, which
  carries no student or enrollment ids), and `[]` for anyone else.
  `cart.get()`, `cart.add(orderableId)`, `cart.remove(orderableId)` and
  `cart.applyCoupon(code)` keep the anonymous cart under the platform's own key,
  so the platform's cart and checkout pages see the same cart. `createOrder()`
  (the cart, or `{ orderableId }` for one item) returns the order with
  `checkoutUrl`, the organization's own checkout page (`/siparis/<order slug>`);
  `redirectToCheckout()` sends the buyer there and `signInUrl(returnTo)` builds
  the sign-in link that brings them back.

- `@teachfluence/sdk/react`: `useViewer`, `useEnrollments` and `useCart` over
  `client.site`. Every `useCart` on one client shares one cart.

- `SdkSiteBundleHistory` and `SdkSiteBundleDiff` in the persisted manifest:
  an organization's deployed versions (state, who made each one) and the files
  that differ between two of them. They back `teachfluence site history` and
  `teachfluence site diff` in `@teachfluence/cli`; the SDK does not export them.

- `SdkCreateSiteBundleSourceUpload`, `SdkAttachSiteBundleSource`,
  `SdkCreateSiteBundleSourceDownload` and `SdkMergeLiveSiteBundle` in the
  persisted manifest. They back `teachfluence deploy --source`, `site pull` and
  `site merge`; the SDK does not export them.

- `SdkSiteVersions` and `SdkSiteVersionFiles` in the persisted manifest: which
  versions are live, what each was built on, and the files of one version. They
  back `teachfluence deploy`, `site pull` and `site sync` in the CLI; the SDK
  does not export them.

- Catalog reads a site bundle can make with a publishable key, none of them
  about the visitor, so their answers can be built once and cached:
  `catalog.courses` (`SdkCatalogCourses`), `catalog.coursePage`
  (`SdkCatalogCourse`), `catalog.bundles` (`SdkCatalogBundles`),
  `catalog.bundle` (`SdkCatalogBundle`), `catalog.courseTerms`
  (`SdkCatalogCourseTerms`, course terms and live events in one list),
  `catalog.liveEvents` (`SdkCatalogLiveEvents`), `catalog.liveEventPage`
  (`SdkCatalogLiveEvent`), `catalog.instructors` (`SdkCatalogInstructors`),
  `catalog.instructor` (`SdkCatalogInstructor`), `catalog.megaMenu`
  (`SdkCatalogMegaMenu`, tag groups and the first products of each kind) and,
  for a sitemap, `catalog.sitemap` (`SdkCatalogSitemap`, product pages with
  slugs and last-changed dates) and `catalog.sitemapPages`
  (`SdkCatalogSitemapPages`, web pages). Lists take `tagIds`, `excludeTagIds`,
  `query` and `sortBy` where the API does. Only published, listed products of
  the key's organization come back; the API decides that, not the document.
  Every list fits the API's complexity limit at `first: 100`, so list rows
  carry what a card or menu shows and the page reads carry the rest:
  instructors, custom fields and content stats are on `catalog.coursePage`
  and `catalog.liveEventPage`, not on `catalog.courses` or
  `catalog.courseTerms` rows, and `catalog.megaMenu` entries are links (id,
  slug, title, image, tag ids) without prices or sale state.

### Changed

- **Breaking:** `session.viewer()` (`SdkViewerSession`) now answers
  `{ viewerSession: { isSignedIn, displayName, avatarUrl, studentIdHash } }`
  instead of `{ viewer }`. It carries no email and no ids, so a site bundle can
  ask it; use `SdkViewerProfile` on your own server for the email.

- The README's "Sessions" section and the `community` and `session` docs no
  longer suggest `loginWithOtp` or `loginWithPassword` with a publishable key.
  The API refuses the sign-in, sign-in code and password-reset operations for a
  publishable key; send visitors to the organization's sign-in page, `/giris`,
  and use `transport: 'proxy'` on a site bundle we serve.

## [0.15.0]

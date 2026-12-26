# Changelog

## [2.4.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.3.3...loro-mirror-v2.4.0) (2026-12-26)


### Features

* **core:** show defaults for required fields that the doc lacks, without writing them ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **core:** throw for values that Loro cannot store, such as a Date or undefined in a list ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))


### Bug Fixes

* **core:** empty a root in the doc when it is removed from the state or set to null ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **core:** keep external doc operations when setState commits ([#105](https://github.com/loro-dev/loro-mirror/issues/105)) ([df69ef0](https://github.com/loro-dev/loro-mirror/commit/df69ef025b25f36980483bfb7139d871ac4d525b)), closes [#104](https://github.com/loro-dev/loro-mirror/issues/104)
* **core:** keep the content of mergeable containers that are set again ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **core:** make fields with required false optional in InferInputType ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **core:** replace an old container where the schema has a transform ([#108](https://github.com/loro-dev/loro-mirror/issues/108)) ([0c0be06](https://github.com/loro-dev/loro-mirror/commit/0c0be06755e361f308f94276691b78fb83cc11b2))
* **core:** support lists that contain the same id more than once ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **core:** undo an update as a whole if it fails halfway ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **deps:** require loro-crdt 1.16.4 or later ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* keep the state and the doc the same, with a simpler core ([#107](https://github.com/loro-dev/loro-mirror/issues/107)) ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))
* **react:** stop rendering forever with inline selectors and accept options in setters ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))


### Performance Improvements

* **core:** update only what changed in long lists ([d872323](https://github.com/loro-dev/loro-mirror/commit/d872323ca721ec34e2fc670bbf5cdb8ced3c38bb))

## [2.3.3](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.3.2...loro-mirror-v2.3.3) (2026-09-10)


### Bug Fixes

* **core:** drop doc events targeting schema.Ignore fields ([#97](https://github.com/loro-dev/loro-mirror/issues/97)) ([217012a](https://github.com/loro-dev/loro-mirror/commit/217012a59e310e94fd829c4e25d34feb3c9eb6dc))

## [2.3.2](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.3.1...loro-mirror-v2.3.2) (2026-09-09)


### Performance Improvements

* **core:** copy paths for single text events ([#99](https://github.com/loro-dev/loro-mirror/issues/99)) ([f2aa415](https://github.com/loro-dev/loro-mirror/commit/f2aa4156f7763cc1bd81b6baab23d2bd89eaf6b1))

## [2.3.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.3.0...loro-mirror-v2.3.1) (2026-08-29)


### Bug Fixes

* **core:** preserve cid-prefixed user strings ([#94](https://github.com/loro-dev/loro-mirror/issues/94)) ([729dac5](https://github.com/loro-dev/loro-mirror/commit/729dac5a52e3821724750b18583065fc6e61ef39))


### Performance Improvements

* **core:** avoid full traversal for unknown roots ([#92](https://github.com/loro-dev/loro-mirror/issues/92)) ([1a2ac39](https://github.com/loro-dev/loro-mirror/commit/1a2ac39d31db5252cfe0c567d1953b5bf8a66d26))

## [2.3.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.2.1...loro-mirror-v2.3.0) (2026-08-27)


### Features

* **core:** add ignoreUnknownProperties option for forward compatibility ([#90](https://github.com/loro-dev/loro-mirror/issues/90)) ([a215de8](https://github.com/loro-dev/loro-mirror/commit/a215de82f7b50584d44a25add4bfcccb0c43dc4c))

## [2.2.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.2.0...loro-mirror-v2.2.1) (2026-08-04)


### Bug Fixes

* **core:** avoid double mirror startup traversal ([#86](https://github.com/loro-dev/loro-mirror/issues/86)) ([ab27615](https://github.com/loro-dev/loro-mirror/commit/ab2761507c60aa21376cc1311abb1e28d40c986c))
* **core:** preserve $cid across Immer draft mutations ([#88](https://github.com/loro-dev/loro-mirror/issues/88)) ([2b9e335](https://github.com/loro-dev/loro-mirror/commit/2b9e335907d295025e300d199813591777a0cc60))

## [2.2.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.1.1...loro-mirror-v2.2.0) (2026-06-15)


### Features

* support mergeable map child containers ([#85](https://github.com/loro-dev/loro-mirror/issues/85)) ([370f6f0](https://github.com/loro-dev/loro-mirror/commit/370f6f045bf9033f9158808e79e6c62369462f62))


### Bug Fixes

* **core:** reject root-level primitives in initialState ([#83](https://github.com/loro-dev/loro-mirror/issues/83)) ([7a521bc](https://github.com/loro-dev/loro-mirror/commit/7a521bcf876dd07917d57bd935fbd01f87800dbd))

## [2.1.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.1.0...loro-mirror-v2.1.1) (2026-04-29)


### Bug Fixes

* **core:** preserve movable root containers from initial state ([#81](https://github.com/loro-dev/loro-mirror/issues/81)) ([9808bc5](https://github.com/loro-dev/loro-mirror/commit/9808bc5441b645a3b05abda5b746d97bb9e5433b))

## [2.1.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v2.0.0...loro-mirror-v2.1.0) (2026-03-24)


### Features

* Support transforming primitive types using a codec ([#73](https://github.com/loro-dev/loro-mirror/issues/73)) ([2045d5f](https://github.com/loro-dev/loro-mirror/commit/2045d5f6ecfb35172a7f52d3addb10dff8db61f7))


### Bug Fixes

* infer correct type for schema.String&lt;T&gt;({ required: false }) ([#69](https://github.com/loro-dev/loro-mirror/issues/69)) ([e24056d](https://github.com/loro-dev/loro-mirror/commit/e24056d2510e40d4a0bea9499685a93d1f56f5a4))

## [2.0.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.2.2...loro-mirror-v2.0.0) (2026-03-24)


### ⚠ BREAKING CHANGES

* **core:** add ephemeral sync and replace direction with source ([#77](https://github.com/loro-dev/loro-mirror/issues/77))

### Features

* **core:** add ephemeral sync and replace direction with source ([#77](https://github.com/loro-dev/loro-mirror/issues/77)) ([267d552](https://github.com/loro-dev/loro-mirror/commit/267d5522ecdd0875241a73f0e23d8265acf7fa02))

## [1.2.2](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.2.1...loro-mirror-v1.2.2) (2026-01-13)


### Bug Fixes

* **core:** minimize list diffs for reorders ([#70](https://github.com/loro-dev/loro-mirror/issues/70)) ([3e75aaa](https://github.com/loro-dev/loro-mirror/commit/3e75aaadda4eea7b14499c42d105d0e65b06ba77))
* **mirror:** treat undefined values in Map as non-existent fields ([#66](https://github.com/loro-dev/loro-mirror/issues/66)) ([3aa6c97](https://github.com/loro-dev/loro-mirror/commit/3aa6c9747dcf594a74f744cf7414b1ee77ef3f61))

## [1.2.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.2.0...loro-mirror-v1.2.1) (2025-12-18)


### Bug Fixes

* **core:** suppress Any subtree schema warnings ([#64](https://github.com/loro-dev/loro-mirror/issues/64)) ([7fbece8](https://github.com/loro-dev/loro-mirror/commit/7fbece85a763f78f00e72e586dbdd85b43d393ed))

## [1.2.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.1.3...loro-mirror-v1.2.0) (2025-12-13)


### Features

* schema.Any() ([#60](https://github.com/loro-dev/loro-mirror/issues/60)) ([87101ec](https://github.com/loro-dev/loro-mirror/commit/87101eca84d71d74c889d29579df550c3058f7dd))

## [1.1.3](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.1.2...loro-mirror-v1.1.3) (2025-12-13)


### Bug Fixes

* use explicit .js extensions for ESM-compliant imports ([#58](https://github.com/loro-dev/loro-mirror/issues/58)) ([d6ee6fe](https://github.com/loro-dev/loro-mirror/commit/d6ee6fe6f9e0781b6f8440075115d6315e3c1594))

## [1.1.2](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.1.1...loro-mirror-v1.1.2) (2025-12-06)


### Miscellaneous Chores

* **loro-mirror:** Synchronize loro-mirror-suite versions

## [1.1.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.1.0...loro-mirror-v1.1.1) (2025-10-27)


### Miscellaneous Chores

* **loro-mirror:** Synchronize loro-mirror-suite versions

## [1.1.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.0.4...loro-mirror-v1.1.0) (2025-10-14)


### Features

* **core:** expose commit metadata options in setState ([#51](https://github.com/loro-dev/loro-mirror/issues/51)) ([f1dfabb](https://github.com/loro-dev/loro-mirror/commit/f1dfabbba96f16b21666d7396f8705b6816608c5))

## [1.0.4](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.0.3...loro-mirror-v1.0.4) (2025-10-12)


### Bug Fixes

* $cid as non-enumerable property ([#48](https://github.com/loro-dev/loro-mirror/issues/48)) ([5cb6394](https://github.com/loro-dev/loro-mirror/commit/5cb6394424ee3347ea21c3f626d87b7a8958a8b0))

## [1.0.3](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.0.2...loro-mirror-v1.0.3) (2025-09-28)

### Bug Fixes

- ensure is assigned ([bc30a92](https://github.com/loro-dev/loro-mirror/commit/bc30a9200fbabc6377f15d063ddbbd4ebb1ca189))

## [1.0.2](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.0.1...loro-mirror-v1.0.2) (2025-09-25)

### Bug Fixes

- **core:** restore injection for map record entries ([9050513](https://github.com/loro-dev/loro-mirror/commit/9050513685bdd971839663cc79fa9075940d0dbf))

## [1.0.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v1.0.0...loro-mirror-v1.0.1) (2025-09-22)

### Performance Improvements

- make validator faster by caching checked immer obj ([#40](https://github.com/loro-dev/loro-mirror/issues/40)) ([88b2382](https://github.com/loro-dev/loro-mirror/commit/88b2382321457afe31f645996428a5dd83c337c5))

## [1.0.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v0.1.1...loro-mirror-v1.0.0) (2025-09-22)

### ⚠ BREAKING CHANGES

- make events synchronous by using loro-crdt@1.8.0 ([#39](https://github.com/loro-dev/loro-mirror/issues/39))

### Features

- **core:** `getContainerIds` method ([#37](https://github.com/loro-dev/loro-mirror/issues/37)) ([81fa104](https://github.com/loro-dev/loro-mirror/commit/81fa104252d8870e0a1f30996cb54b40c0890498))
- make events synchronous by using loro-crdt@1.8.0 ([#39](https://github.com/loro-dev/loro-mirror/issues/39)) ([27aa95b](https://github.com/loro-dev/loro-mirror/commit/27aa95ba135e56ee3e3f56fb7f1a18cf448938f7))

## [0.1.1](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v0.1.0...loro-mirror-v0.1.1) (2025-09-17)

### Bug Fixes

- can be unassigned during diff, so allow null return for idSelector ([2bfdaf2](https://github.com/loro-dev/loro-mirror/commit/2bfdaf2e7d6ee2b71e1c296760aa66a155c7fb11))

## [0.1.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v0.1.0...loro-mirror-v0.1.0) (2025-09-12)

### Features

- add catchall for LoroMap ([#11](https://github.com/loro-dev/loro-mirror/issues/11)) ([8cb7d13](https://github.com/loro-dev/loro-mirror/commit/8cb7d1312d5619f4c7a32c253d5686a57494ffde))
- add support for MovableList ([0684e93](https://github.com/loro-dev/loro-mirror/commit/0684e933bf949de12b86060ce45a707f39b6ba6c))
- clean thing up, use new diff impl ([e15eab3](https://github.com/loro-dev/loro-mirror/commit/e15eab3ce65395fd0269eb682ecacbdeec8ca9f4))
- **core,react:** support draft-style setState; honor schema.Ignore; sync docs ([6cda9a2](https://github.com/loro-dev/loro-mirror/commit/6cda9a2c46b957005f13372c34f4063fc1de197a))
- **core:** add withCid ($cid) support for maps and tree node.data ([#19](https://github.com/loro-dev/loro-mirror/issues/19)) ([b031b09](https://github.com/loro-dev/loro-mirror/commit/b031b096ecb4c4db54529bfd2a9b04c49ba9b0c0))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- default required is true, add custom string type ([0e06194](https://github.com/loro-dev/loro-mirror/commit/0e06194278e1ac8b3c12b1dbf10148a8ffb2d67f))
- default required is true, add custom string type ([4d49bcd](https://github.com/loro-dev/loro-mirror/commit/4d49bcdd2f1d1140fd254652897866701c6a3846))
- LoroTree ([#16](https://github.com/loro-dev/loro-mirror/issues/16)) ([3990702](https://github.com/loro-dev/loro-mirror/commit/399070207f8c408c4f381ac5303b6ff0dd7acfa3))
- make setState async to avoid correctness problem ([#24](https://github.com/loro-dev/loro-mirror/issues/24)) ([cc234c3](https://github.com/loro-dev/loro-mirror/commit/cc234c3a1648704b5b44427e0728514cb7fa4832))
- move implementation to use virtual movable list ([8f44d64](https://github.com/loro-dev/loro-mirror/commit/8f44d6422f35c5a0eafd24d2a0598b4650d2dc85))
- refactor better movableListDiff ([dc654f9](https://github.com/loro-dev/loro-mirror/commit/dc654f9915c3b21c7d3ab3513c1d87e02b7e4628))
- state update tagging, default container inferring, fix: container initialization, misc ([#6](https://github.com/loro-dev/loro-mirror/issues/6)) ([ab41789](https://github.com/loro-dev/loro-mirror/commit/ab41789358b5679c1d8417da1a9597386b910ae8))
- support set and set-container op for MovableList ([cce36e8](https://github.com/loro-dev/loro-mirror/commit/cce36e8b094b26d3be27377811546499424031ae))

### Bug Fixes

- a few potential errors ([5784d31](https://github.com/loro-dev/loro-mirror/commit/5784d31ee4f31aa09062b779e35cf6ec25205b74))
- better list diff ([f3d01c6](https://github.com/loro-dev/loro-mirror/commit/f3d01c66fd831468d460e8f983735e0190b4c2de))
- container schema changes on update diff ([de6d18c](https://github.com/loro-dev/loro-mirror/commit/de6d18c1228d3c4003e131786f9f76a252513055))
- **core:** avoid writes on initState and normalize shape ([#20](https://github.com/loro-dev/loro-mirror/issues/20)) ([99bc365](https://github.com/loro-dev/loro-mirror/commit/99bc365d0352a2e1ae51ce90da6196ad0edff07b))
- **core:** make MovableList diff robust and support primitive items ([54c296a](https://github.com/loro-dev/loro-mirror/commit/54c296af3a393c7f1e5a91f1b437e42f41d085eb))
- **core:** prevent divergence with null map values ([#18](https://github.com/loro-dev/loro-mirror/issues/18)) ([3fc3965](https://github.com/loro-dev/loro-mirror/commit/3fc3965d02851e64903aab1ff119f69111342861))
- **core:** prevent spurious changes for unchanged ""/null in maps ([2b48f76](https://github.com/loro-dev/loro-mirror/commit/2b48f76a0281d9132c88c79d4053113490c5c5b1))
- diffing text containers inside maps ([8298d29](https://github.com/loro-dev/loro-mirror/commit/8298d298290193825ac26e9a1a2ea2409489fcee))
- duplicate notifications, list deletion with id-selector ([#4](https://github.com/loro-dev/loro-mirror/issues/4)) ([e4a287e](https://github.com/loro-dev/loro-mirror/commit/e4a287e65af6065de68acea505d660f66a63c0db))
- handle child container creation correctly ([f528f42](https://github.com/loro-dev/loro-mirror/commit/f528f42d1fd3de37ebf740dba5ad4857eb9bcfda))
- initState shuold not override doc init state ([dc59fa8](https://github.com/loro-dev/loro-mirror/commit/dc59fa8975313afa49ebad1097a946c01b981b57))
- jotai sub ([90944c8](https://github.com/loro-dev/loro-mirror/commit/90944c8b2d399dd781fe73f1b591567e25cecd11))
- list update ([14ab4ec](https://github.com/loro-dev/loro-mirror/commit/14ab4ecdfae5e0835b0036939441ecfc57e9e73b))
- make all current tests pass ([6a500bb](https://github.com/loro-dev/loro-mirror/commit/6a500bbb1419467fe48a3067b9e7428485697e1a))
- make schemaless case work ([27361f8](https://github.com/loro-dev/loro-mirror/commit/27361f8222f0f813a12ff42f8889ff4140e8a9b4))
- make withCid as default behavior and rm this config ([#23](https://github.com/loro-dev/loro-mirror/issues/23)) ([b97ba42](https://github.com/loro-dev/loro-mirror/commit/b97ba4209ae0057c940927bee9c279bb1327302f))
- **mirror:** properly initializing and updating text containers ([ee1cf29](https://github.com/loro-dev/loro-mirror/commit/ee1cf294ee8ea5532e66a3421aa1af979f0d950d))
- movable list diff issue ([84c308c](https://github.com/loro-dev/loro-mirror/commit/84c308c7392b96885d522729a18c24e09de70f36))
- proper container initialization from schema ([#1](https://github.com/loro-dev/loro-mirror/issues/1)) ([d1f7e65](https://github.com/loro-dev/loro-mirror/commit/d1f7e65e458908f908b02419c856590f11850780))
- recursive schema definition ([#2](https://github.com/loro-dev/loro-mirror/issues/2)) ([16a1c7a](https://github.com/loro-dev/loro-mirror/commit/16a1c7a3cb70d6a0950017b376b255ef334e0b2c))
- refine impl of loro list diff and apply ([2275914](https://github.com/loro-dev/loro-mirror/commit/2275914ed551a8fef3bca56e3b60819914ec2fe7))

## [0.1.0](https://github.com/loro-dev/loro-mirror/compare/loro-mirror-v0.1.0...loro-mirror-v0.1.0) (2025-09-12)

### Features

- add catchall for LoroMap ([#11](https://github.com/loro-dev/loro-mirror/issues/11)) ([8cb7d13](https://github.com/loro-dev/loro-mirror/commit/8cb7d1312d5619f4c7a32c253d5686a57494ffde))
- add support for MovableList ([0684e93](https://github.com/loro-dev/loro-mirror/commit/0684e933bf949de12b86060ce45a707f39b6ba6c))
- clean thing up, use new diff impl ([e15eab3](https://github.com/loro-dev/loro-mirror/commit/e15eab3ce65395fd0269eb682ecacbdeec8ca9f4))
- **core,react:** support draft-style setState; honor schema.Ignore; sync docs ([6cda9a2](https://github.com/loro-dev/loro-mirror/commit/6cda9a2c46b957005f13372c34f4063fc1de197a))
- **core:** add withCid ($cid) support for maps and tree node.data ([#19](https://github.com/loro-dev/loro-mirror/issues/19)) ([b031b09](https://github.com/loro-dev/loro-mirror/commit/b031b096ecb4c4db54529bfd2a9b04c49ba9b0c0))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- default required is true, add custom string type ([0e06194](https://github.com/loro-dev/loro-mirror/commit/0e06194278e1ac8b3c12b1dbf10148a8ffb2d67f))
- default required is true, add custom string type ([4d49bcd](https://github.com/loro-dev/loro-mirror/commit/4d49bcdd2f1d1140fd254652897866701c6a3846))
- LoroTree ([#16](https://github.com/loro-dev/loro-mirror/issues/16)) ([3990702](https://github.com/loro-dev/loro-mirror/commit/399070207f8c408c4f381ac5303b6ff0dd7acfa3))
- make setState async to avoid correctness problem ([#24](https://github.com/loro-dev/loro-mirror/issues/24)) ([cc234c3](https://github.com/loro-dev/loro-mirror/commit/cc234c3a1648704b5b44427e0728514cb7fa4832))
- move implementation to use virtual movable list ([8f44d64](https://github.com/loro-dev/loro-mirror/commit/8f44d6422f35c5a0eafd24d2a0598b4650d2dc85))
- refactor better movableListDiff ([dc654f9](https://github.com/loro-dev/loro-mirror/commit/dc654f9915c3b21c7d3ab3513c1d87e02b7e4628))
- state update tagging, default container inferring, fix: container initialization, misc ([#6](https://github.com/loro-dev/loro-mirror/issues/6)) ([ab41789](https://github.com/loro-dev/loro-mirror/commit/ab41789358b5679c1d8417da1a9597386b910ae8))
- support set and set-container op for MovableList ([cce36e8](https://github.com/loro-dev/loro-mirror/commit/cce36e8b094b26d3be27377811546499424031ae))

### Bug Fixes

- a few potential errors ([5784d31](https://github.com/loro-dev/loro-mirror/commit/5784d31ee4f31aa09062b779e35cf6ec25205b74))
- better list diff ([f3d01c6](https://github.com/loro-dev/loro-mirror/commit/f3d01c66fd831468d460e8f983735e0190b4c2de))
- container schema changes on update diff ([de6d18c](https://github.com/loro-dev/loro-mirror/commit/de6d18c1228d3c4003e131786f9f76a252513055))
- **core:** avoid writes on initState and normalize shape ([#20](https://github.com/loro-dev/loro-mirror/issues/20)) ([99bc365](https://github.com/loro-dev/loro-mirror/commit/99bc365d0352a2e1ae51ce90da6196ad0edff07b))
- **core:** make MovableList diff robust and support primitive items ([54c296a](https://github.com/loro-dev/loro-mirror/commit/54c296af3a393c7f1e5a91f1b437e42f41d085eb))
- **core:** prevent divergence with null map values ([#18](https://github.com/loro-dev/loro-mirror/issues/18)) ([3fc3965](https://github.com/loro-dev/loro-mirror/commit/3fc3965d02851e64903aab1ff119f69111342861))
- **core:** prevent spurious changes for unchanged ""/null in maps ([2b48f76](https://github.com/loro-dev/loro-mirror/commit/2b48f76a0281d9132c88c79d4053113490c5c5b1))
- diffing text containers inside maps ([8298d29](https://github.com/loro-dev/loro-mirror/commit/8298d298290193825ac26e9a1a2ea2409489fcee))
- duplicate notifications, list deletion with id-selector ([#4](https://github.com/loro-dev/loro-mirror/issues/4)) ([e4a287e](https://github.com/loro-dev/loro-mirror/commit/e4a287e65af6065de68acea505d660f66a63c0db))
- handle child container creation correctly ([f528f42](https://github.com/loro-dev/loro-mirror/commit/f528f42d1fd3de37ebf740dba5ad4857eb9bcfda))
- initState shuold not override doc init state ([dc59fa8](https://github.com/loro-dev/loro-mirror/commit/dc59fa8975313afa49ebad1097a946c01b981b57))
- jotai sub ([90944c8](https://github.com/loro-dev/loro-mirror/commit/90944c8b2d399dd781fe73f1b591567e25cecd11))
- list update ([14ab4ec](https://github.com/loro-dev/loro-mirror/commit/14ab4ecdfae5e0835b0036939441ecfc57e9e73b))
- make all current tests pass ([6a500bb](https://github.com/loro-dev/loro-mirror/commit/6a500bbb1419467fe48a3067b9e7428485697e1a))
- make schemaless case work ([27361f8](https://github.com/loro-dev/loro-mirror/commit/27361f8222f0f813a12ff42f8889ff4140e8a9b4))
- make withCid as default behavior and rm this config ([#23](https://github.com/loro-dev/loro-mirror/issues/23)) ([b97ba42](https://github.com/loro-dev/loro-mirror/commit/b97ba4209ae0057c940927bee9c279bb1327302f))
- **mirror:** properly initializing and updating text containers ([ee1cf29](https://github.com/loro-dev/loro-mirror/commit/ee1cf294ee8ea5532e66a3421aa1af979f0d950d))
- movable list diff issue ([84c308c](https://github.com/loro-dev/loro-mirror/commit/84c308c7392b96885d522729a18c24e09de70f36))
- proper container initialization from schema ([#1](https://github.com/loro-dev/loro-mirror/issues/1)) ([d1f7e65](https://github.com/loro-dev/loro-mirror/commit/d1f7e65e458908f908b02419c856590f11850780))
- recursive schema definition ([#2](https://github.com/loro-dev/loro-mirror/issues/2)) ([16a1c7a](https://github.com/loro-dev/loro-mirror/commit/16a1c7a3cb70d6a0950017b376b255ef334e0b2c))
- refine impl of loro list diff and apply ([2275914](https://github.com/loro-dev/loro-mirror/commit/2275914ed551a8fef3bca56e3b60819914ec2fe7))

## 0.1.0 (2025-09-12)

### Features

- add catchall for LoroMap ([#11](https://github.com/loro-dev/loro-mirror/issues/11)) ([8cb7d13](https://github.com/loro-dev/loro-mirror/commit/8cb7d1312d5619f4c7a32c253d5686a57494ffde))
- add support for MovableList ([0684e93](https://github.com/loro-dev/loro-mirror/commit/0684e933bf949de12b86060ce45a707f39b6ba6c))
- clean thing up, use new diff impl ([e15eab3](https://github.com/loro-dev/loro-mirror/commit/e15eab3ce65395fd0269eb682ecacbdeec8ca9f4))
- **core,react:** support draft-style setState; honor schema.Ignore; sync docs ([6cda9a2](https://github.com/loro-dev/loro-mirror/commit/6cda9a2c46b957005f13372c34f4063fc1de197a))
- **core:** add withCid ($cid) support for maps and tree node.data ([#19](https://github.com/loro-dev/loro-mirror/issues/19)) ([b031b09](https://github.com/loro-dev/loro-mirror/commit/b031b096ecb4c4db54529bfd2a9b04c49ba9b0c0))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- **core:** MovableList, Text Container fixes, Diff Improvements ([e7b4622](https://github.com/loro-dev/loro-mirror/commit/e7b46228ef55f780c32d239b585546d653624040))
- default required is true, add custom string type ([4d49bcd](https://github.com/loro-dev/loro-mirror/commit/4d49bcdd2f1d1140fd254652897866701c6a3846))
- LoroTree ([#16](https://github.com/loro-dev/loro-mirror/issues/16)) ([3990702](https://github.com/loro-dev/loro-mirror/commit/399070207f8c408c4f381ac5303b6ff0dd7acfa3))
- make setState async to avoid correctness problem ([#24](https://github.com/loro-dev/loro-mirror/issues/24)) ([cc234c3](https://github.com/loro-dev/loro-mirror/commit/cc234c3a1648704b5b44427e0728514cb7fa4832))
- move implementation to use virtual movable list ([8f44d64](https://github.com/loro-dev/loro-mirror/commit/8f44d6422f35c5a0eafd24d2a0598b4650d2dc85))
- refactor better movableListDiff ([dc654f9](https://github.com/loro-dev/loro-mirror/commit/dc654f9915c3b21c7d3ab3513c1d87e02b7e4628))
- state update tagging, default container inferring, fix: container initialization, misc ([#6](https://github.com/loro-dev/loro-mirror/issues/6)) ([ab41789](https://github.com/loro-dev/loro-mirror/commit/ab41789358b5679c1d8417da1a9597386b910ae8))
- support set and set-container op for MovableList ([cce36e8](https://github.com/loro-dev/loro-mirror/commit/cce36e8b094b26d3be27377811546499424031ae))

### Bug Fixes

- a few potential errors ([5784d31](https://github.com/loro-dev/loro-mirror/commit/5784d31ee4f31aa09062b779e35cf6ec25205b74))
- better list diff ([f3d01c6](https://github.com/loro-dev/loro-mirror/commit/f3d01c66fd831468d460e8f983735e0190b4c2de))
- container schema changes on update diff ([de6d18c](https://github.com/loro-dev/loro-mirror/commit/de6d18c1228d3c4003e131786f9f76a252513055))
- **core:** avoid writes on initState and normalize shape ([#20](https://github.com/loro-dev/loro-mirror/issues/20)) ([99bc365](https://github.com/loro-dev/loro-mirror/commit/99bc365d0352a2e1ae51ce90da6196ad0edff07b))
- **core:** make MovableList diff robust and support primitive items ([54c296a](https://github.com/loro-dev/loro-mirror/commit/54c296af3a393c7f1e5a91f1b437e42f41d085eb))
- **core:** prevent divergence with null map values ([#18](https://github.com/loro-dev/loro-mirror/issues/18)) ([3fc3965](https://github.com/loro-dev/loro-mirror/commit/3fc3965d02851e64903aab1ff119f69111342861))
- **core:** prevent spurious changes for unchanged ""/null in maps ([2b48f76](https://github.com/loro-dev/loro-mirror/commit/2b48f76a0281d9132c88c79d4053113490c5c5b1))
- diffing text containers inside maps ([8298d29](https://github.com/loro-dev/loro-mirror/commit/8298d298290193825ac26e9a1a2ea2409489fcee))
- duplicate notifications, list deletion with id-selector ([#4](https://github.com/loro-dev/loro-mirror/issues/4)) ([e4a287e](https://github.com/loro-dev/loro-mirror/commit/e4a287e65af6065de68acea505d660f66a63c0db))
- handle child container creation correctly ([f528f42](https://github.com/loro-dev/loro-mirror/commit/f528f42d1fd3de37ebf740dba5ad4857eb9bcfda))
- initState shuold not override doc init state ([dc59fa8](https://github.com/loro-dev/loro-mirror/commit/dc59fa8975313afa49ebad1097a946c01b981b57))
- jotai sub ([90944c8](https://github.com/loro-dev/loro-mirror/commit/90944c8b2d399dd781fe73f1b591567e25cecd11))
- list update ([14ab4ec](https://github.com/loro-dev/loro-mirror/commit/14ab4ecdfae5e0835b0036939441ecfc57e9e73b))
- make all current tests pass ([6a500bb](https://github.com/loro-dev/loro-mirror/commit/6a500bbb1419467fe48a3067b9e7428485697e1a))
- make schemaless case work ([27361f8](https://github.com/loro-dev/loro-mirror/commit/27361f8222f0f813a12ff42f8889ff4140e8a9b4))
- make withCid as default behavior and rm this config ([#23](https://github.com/loro-dev/loro-mirror/issues/23)) ([b97ba42](https://github.com/loro-dev/loro-mirror/commit/b97ba4209ae0057c940927bee9c279bb1327302f))
- **mirror:** properly initializing and updating text containers ([ee1cf29](https://github.com/loro-dev/loro-mirror/commit/ee1cf294ee8ea5532e66a3421aa1af979f0d950d))
- movable list diff issue ([84c308c](https://github.com/loro-dev/loro-mirror/commit/84c308c7392b96885d522729a18c24e09de70f36))
- proper container initialization from schema ([#1](https://github.com/loro-dev/loro-mirror/issues/1)) ([d1f7e65](https://github.com/loro-dev/loro-mirror/commit/d1f7e65e458908f908b02419c856590f11850780))
- recursive schema definition ([#2](https://github.com/loro-dev/loro-mirror/issues/2)) ([16a1c7a](https://github.com/loro-dev/loro-mirror/commit/16a1c7a3cb70d6a0950017b376b255ef334e0b2c))
- refine impl of loro list diff and apply ([2275914](https://github.com/loro-dev/loro-mirror/commit/2275914ed551a8fef3bca56e3b60819914ec2fe7))

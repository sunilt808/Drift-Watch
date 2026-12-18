const { TestEnvironment } = require('jest-environment-node');

/**
 * Share Node host collection/binary constructors so BSON/MongoDB driver v7
 * `instanceof` checks (Map, Set, Uint8Array, ArrayBuffer) match across Jest's VM realm.
 */
class HostBuiltinsNodeEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.Map = Map;
    this.global.Set = Set;
    this.global.Uint8Array = Uint8Array;
    this.global.ArrayBuffer = ArrayBuffer;
  }
}

module.exports = HostBuiltinsNodeEnvironment;

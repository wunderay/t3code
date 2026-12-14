import { assert, it } from "@effect/vitest";
import { driveRoots, driveScript } from "./windowsDriveProtection.ts";
it("accepts only drive roots and excludes folders and shell input", () => {
  assert.deepEqual(driveRoots(["e:/", "E:\\", "H:\\", "E:\\project", "a:", "1:\\", "F:\\'"]), [
    "E:\\",
    "H:\\",
  ]);
  for (const paths of [["C:\\"], ["E:\\", "bad"], ["F:\\'"], ["\\\\host\\share"], []]) {
    assert.throws(() => driveScript(paths, true));
  }
  assert.throws(() => driveScript(["E:\\"], true, "not a sandbox SID"));
});
it("limits the repair to verified group membership and refuses unsupported filesystems", () => {
  const check = driveScript(["E:\\", "H:\\"], false, "S-1-5-21-1-2-3-1001");
  assert.include(check, "$repair=$false");
  assert.include(check, "$members.Count -ne 1");
  assert.include(check, "$drive.DriveFormat -ne 'NTFS'");
  assert.include(check, "$sid.Value -ne $expected");
  const repair = driveScript(["E:\\", "H:\\"], true);
  assert.include(repair, "'FullControl','ContainerInherit,ObjectInherit','None','Deny'");
  assert.include(repair, "$repair=$true");
  assert.notInclude(repair, "F:\\");
});

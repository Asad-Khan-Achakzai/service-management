#!/usr/bin/env node
/**
 * EMP-000003 cleanup helper.
 * Default: backup + dependency scan + dry-run. No writes.
 * Pass --execute only after explicit approval.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MongoClient, ObjectId } from 'mongodb';

const URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true';
const DB_NAME = process.env.MONGODB_DB || 'service_management';
const EXECUTE = process.argv.includes('--execute');

const COMPANY_ID = '6b32794f26c2a3c79154f00a';
const TARGET = {
  employeeId: '6b33c55193bbcf5f3557e0f1',
  profileId: '6b33c55193bbcf5f3557e0f7',
  code: 'EMP-000003'
};
const RETAIN = {
  employeeId: '6b33c55c93bbcf5f3557e11e',
  profileId: '6b33c55c93bbcf5f3557e124',
  userId: '6b33c55c93bbcf5f3557e12e',
  photoId: '6b33c55d93bbcf5f3557e13a',
  code: 'EMP-000004',
  serviceId: '6b33c61993bbcf5f3557e655',
  serviceNumber: 'SRV-000001'
};
const KAMAL = {
  employeeId: '6b3279fc26c2a3c79154f1b1',
  profileId: '6b3279fc26c2a3c79154f1b7',
  userId: '6b3279fc26c2a3c79154f1c1',
  photoId: '6b32a77fa9a8bcec93ba8368',
  code: 'EMP-000001'
};
const LEFTOVERS = {
  emp000002: '6b33c53a93bbcf5f3557e088',
  emp000006: null
};

const oid = value => new ObjectId(value);
const idStrings = (...values) => values.filter(Boolean).map(String);

function serialize(value) {
  return JSON.parse(JSON.stringify(value, (_key, current) => {
    if (current && typeof current === 'object' && current._bsontype === 'ObjectId') return String(current);
    if (current instanceof Date) return current.toISOString();
    return current;
  }));
}

function containsAnyId(doc, ids) {
  const text = JSON.stringify(serialize(doc));
  return ids.filter(id => text.includes(id));
}

async function main() {
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DB_NAME);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = `/tmp/vsp-cleanup-emp-000003-${stamp}`;
  await mkdir(backupDir, { recursive: true });

  const employees = db.collection('employees');
  const profiles = db.collection('driver_profiles');
  const users = db.collection('users');
  const attachments = db.collection('attachments');
  const services = db.collection('services');

  const targetEmployee = await employees.findOne({ _id: oid(TARGET.employeeId) });
  const targetProfile = await profiles.findOne({ _id: oid(TARGET.profileId) });
  const retainEmployee = await employees.findOne({ _id: oid(RETAIN.employeeId) });
  const retainProfile = await profiles.findOne({ _id: oid(RETAIN.profileId) });
  const retainUser = await users.findOne({ _id: oid(RETAIN.userId) });
  const retainPhoto = await attachments.findOne({ _id: oid(RETAIN.photoId) });
  const retainService = await services.findOne({ _id: oid(RETAIN.serviceId) });
  const kamalEmployee = await employees.findOne({ _id: oid(KAMAL.employeeId) });
  const kamalProfile = await profiles.findOne({ _id: oid(KAMAL.profileId) });
  const kamalUser = await users.findOne({ _id: oid(KAMAL.userId) });
  const kamalPhoto = await attachments.findOne({ _id: oid(KAMAL.photoId) });
  const leftover002 = await employees.findOne({ _id: oid(LEFTOVERS.emp000002) });
  const leftover006 = await employees.findOne({ code: 'EMP-000006', email: 'search.bug.driver@example.com' });
  const retainShifts = await db.collection('employee_shift_assignments').countDocuments({ employeeId: oid(RETAIN.employeeId) });
  const targetShifts = await db.collection('employee_shift_assignments').countDocuments({ employeeId: oid(TARGET.employeeId) });
  const quettaDrivers = await profiles.find({ companyId: oid(COMPANY_ID) }).toArray();
  const quettaEmployees = await employees.find({ _id: { $in: quettaDrivers.map(row => row.employeeId) } }).toArray();
  const employeeById = new Map(quettaEmployees.map(row => [String(row._id), row]));

  const backup = {
    exportedAt: new Date().toISOString(),
    companyId: COMPANY_ID,
    targetEmployee: serialize(targetEmployee),
    targetProfile: serialize(targetProfile),
    retainEmployee: serialize(retainEmployee),
    retainProfile: serialize(retainProfile),
    retainUser: serialize(retainUser),
    retainPhoto: serialize(retainPhoto),
    retainService: serialize(retainService),
    kamalEmployee: serialize(kamalEmployee),
    kamalProfile: serialize(kamalProfile),
    kamalUser: serialize(kamalUser),
    kamalPhoto: serialize(kamalPhoto),
    leftoverEmp000002: serialize(leftover002),
    leftoverEmp000006: serialize(leftover006),
    quettaDriverList: quettaDrivers.map(profile => {
      const employee = employeeById.get(String(profile.employeeId));
      return {
        profileId: String(profile._id),
        employeeId: String(profile.employeeId),
        code: employee?.code ?? null,
        name: employee?.name ?? null,
        email: employee?.email ?? null,
        phone: employee?.phone ?? null,
        userId: employee?.userId ? String(employee.userId) : null
      };
    })
  };
  await writeFile(join(backupDir, 'backup.json'), JSON.stringify(backup, null, 2));

  const scanIds = idStrings(TARGET.employeeId, TARGET.profileId);
  const collections = (await db.listCollections().toArray()).map(row => row.name).sort();
  const hits = [];
  for (const name of collections) {
    const docs = await db.collection(name).find({}).toArray();
    for (const doc of docs) {
      const matched = containsAnyId(doc, scanIds);
      if (!matched.length) continue;
      hits.push({
        collection: name,
        id: String(doc._id),
        matchedIds: matched,
        companyId: doc.companyId ? String(doc.companyId) : null
      });
    }
  }
  await writeFile(join(backupDir, 'dependency-scan.json'), JSON.stringify(hits, null, 2));

  const expectedHits = new Set([
    `employees:${TARGET.employeeId}`,
    `driver_profiles:${TARGET.profileId}`
  ]);
  const unexpectedHits = hits.filter(hit => hit.collection !== 'auditlogs' && !expectedHits.has(`${hit.collection}:${hit.id}`));
  const retainChecks = {
    targetEmployeePresent: Boolean(targetEmployee),
    targetProfilePresent: Boolean(targetProfile),
    targetCompanyOk: String(targetEmployee?.companyId) === COMPANY_ID && String(targetProfile?.companyId) === COMPANY_ID,
    targetCodeOk: targetEmployee?.code === TARGET.code,
    targetUnlinked: !targetEmployee?.userId,
    targetNoPhoto: !targetEmployee?.photoAttachmentId,
    targetProfileOwnsEmployee: String(targetProfile?.employeeId) === TARGET.employeeId,
    retainEmployeePresent: Boolean(retainEmployee),
    retainProfilePresent: Boolean(retainProfile),
    retainUserPresent: Boolean(retainUser),
    retainPhotoPresent: Boolean(retainPhoto),
    retainCompanyOk: String(retainEmployee?.companyId) === COMPANY_ID && String(retainProfile?.companyId) === COMPANY_ID,
    retainCodeOk: retainEmployee?.code === RETAIN.code,
    retainLoginLinked: String(retainEmployee?.userId) === RETAIN.userId && String(retainUser?.employeeId) === RETAIN.employeeId,
    retainPhotoLinked: String(retainEmployee?.photoAttachmentId) === RETAIN.photoId,
    retainProfileOwnsEmployee: String(retainProfile?.employeeId) === RETAIN.employeeId,
    retainServiceAssigned: String(retainService?.currentDriverId || '') === RETAIN.profileId,
    retainServiceNumber: retainService?.reference === RETAIN.serviceNumber,
    retainShiftPresent: retainShifts > 0,
    targetNoShift: targetShifts === 0,
    kamalUnchangedPresent: Boolean(kamalEmployee && kamalProfile && kamalUser),
    leftoverEmp000002Present: Boolean(leftover002),
    leftoverEmp000006Present: Boolean(leftover006)
  };

  const dryRun = {
    mode: 'dry-run',
    backupDir,
    wouldDelete: [
      { collection: 'driver_profiles', id: TARGET.profileId, reason: 'unused Kaleem duplicate profile' },
      { collection: 'employees', id: TARGET.employeeId, reason: 'unused Kaleem duplicate employee EMP-000003' }
    ],
    wouldRetain: [
      { collection: 'employees', id: RETAIN.employeeId, code: RETAIN.code },
      { collection: 'driver_profiles', id: RETAIN.profileId },
      { collection: 'users', id: RETAIN.userId },
      { collection: 'attachments', id: RETAIN.photoId },
      { collection: 'services', id: RETAIN.serviceId, number: RETAIN.serviceNumber },
      { collection: 'employees', id: KAMAL.employeeId, code: KAMAL.code },
      { collection: 'employees', id: LEFTOVERS.emp000002, code: 'EMP-000002' },
      { collection: 'employees', id: leftover006 ? String(leftover006._id) : null, code: 'EMP-000006' }
    ],
    retainChecks,
    scanHitCount: hits.length,
    unexpectedHits,
    abort: unexpectedHits.length > 0 || Object.values(retainChecks).some(value => value !== true)
  };
  await writeFile(join(backupDir, 'dry-run.json'), JSON.stringify(dryRun, null, 2));

  console.log(JSON.stringify({
    backupDir,
    target: {
      employee: targetEmployee && {
        id: String(targetEmployee._id),
        code: targetEmployee.code,
        name: targetEmployee.name,
        email: targetEmployee.email,
        phone: targetEmployee.phone,
        userId: targetEmployee.userId ? String(targetEmployee.userId) : null,
        photoAttachmentId: targetEmployee.photoAttachmentId ? String(targetEmployee.photoAttachmentId) : null,
        companyId: String(targetEmployee.companyId)
      },
      profile: targetProfile && {
        id: String(targetProfile._id),
        employeeId: String(targetProfile.employeeId),
        licenceNumber: targetProfile.licenceNumber,
        liveServiceCount: targetProfile.liveServiceCount,
        assignedVehicleId: targetProfile.assignedVehicleId ? String(targetProfile.assignedVehicleId) : null
      }
    },
    retain: {
      employee: retainEmployee && {
        id: String(retainEmployee._id),
        code: retainEmployee.code,
        email: retainEmployee.email,
        phone: retainEmployee.phone,
        userId: retainEmployee.userId ? String(retainEmployee.userId) : null,
        photoAttachmentId: retainEmployee.photoAttachmentId ? String(retainEmployee.photoAttachmentId) : null
      },
      profile: retainProfile && {
        id: String(retainProfile._id),
        liveServiceCount: retainProfile.liveServiceCount
      },
      user: retainUser && {
        id: String(retainUser._id),
        email: retainUser.email,
        employeeId: retainUser.employeeId ? String(retainUser.employeeId) : null,
        status: retainUser.status
      },
      service: retainService && {
        id: String(retainService._id),
        reference: retainService.reference || null,
        status: retainService.status,
        currentDriverId: retainService.currentDriverId ? String(retainService.currentDriverId) : null
      }
    },
    leftovers: {
      emp000002: leftover002 && { id: String(leftover002._id), code: leftover002.code, email: leftover002.email, phone: leftover002.phone },
      emp000006: leftover006 && { id: String(leftover006._id), code: leftover006.code, email: leftover006.email, phone: leftover006.phone, companyId: String(leftover006.companyId) }
    },
    quettaDrivers: backup.quettaDriverList,
    scanHits: hits,
    unexpectedHits,
    retainChecks,
    abort: dryRun.abort,
    wouldDelete: dryRun.wouldDelete
  }, null, 2));

  if (dryRun.abort) {
    await client.close();
    process.exit(1);
  }

  if (!EXECUTE) {
    await client.close();
    return;
  }

  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const profileDelete = await profiles.deleteOne(
        { _id: oid(TARGET.profileId), companyId: oid(COMPANY_ID), employeeId: oid(TARGET.employeeId) },
        { session }
      );
      const employeeDelete = await employees.deleteOne(
        { _id: oid(TARGET.employeeId), companyId: oid(COMPANY_ID), code: TARGET.code, userId: null },
        { session }
      );
      if (profileDelete.deletedCount !== 1 || employeeDelete.deletedCount !== 1) {
        throw new Error(`Delete count mismatch: profile=${profileDelete.deletedCount} employee=${employeeDelete.deletedCount}`);
      }
    });
  } finally {
    await session.endSession();
  }

  const after = {
    targetEmployeeGone: !(await employees.findOne({ _id: oid(TARGET.employeeId) })),
    targetProfileGone: !(await profiles.findOne({ _id: oid(TARGET.profileId) })),
    retainEmployee: serialize(await employees.findOne({ _id: oid(RETAIN.employeeId) })),
    retainProfile: serialize(await profiles.findOne({ _id: oid(RETAIN.profileId) })),
    retainUser: serialize(await users.findOne({ _id: oid(RETAIN.userId) })),
    retainPhoto: serialize(await attachments.findOne({ _id: oid(RETAIN.photoId) })),
    retainService: serialize(await services.findOne({ _id: oid(RETAIN.serviceId) })),
    kamalEmployee: serialize(await employees.findOne({ _id: oid(KAMAL.employeeId) })),
    leftoverEmp000002: serialize(await employees.findOne({ _id: oid(LEFTOVERS.emp000002) })),
    leftoverEmp000006: serialize(await employees.findOne({ code: 'EMP-000006', email: 'search.bug.driver@example.com' })),
    auditLogsKept: await db.collection('auditlogs').countDocuments({
      _id: { $in: [oid('6b33c55193bbcf5f3557e0f3'), oid('6b33c55193bbcf5f3557e0f9')] }
    }),
    quettaKaleemCodes: (await employees.find({ companyId: oid(COMPANY_ID), email: 'kaleemkhan@gmail.com' }).project({ code: 1, userId: 1, photoAttachmentId: 1 }).toArray()).map(row => ({
      id: String(row._id),
      code: row.code,
      userId: row.userId ? String(row.userId) : null,
      photoAttachmentId: row.photoAttachmentId ? String(row.photoAttachmentId) : null
    }))
  };
  await writeFile(join(backupDir, 'after-delete.json'), JSON.stringify(after, null, 2));
  console.log(JSON.stringify({
    mode: 'executed',
    backupDir,
    deleted: dryRun.wouldDelete,
    after: {
      targetEmployeeGone: after.targetEmployeeGone,
      targetProfileGone: after.targetProfileGone,
      retainEmployeeCode: after.retainEmployee?.code ?? null,
      retainUserId: after.retainEmployee?.userId ?? null,
      retainPhotoId: after.retainEmployee?.photoAttachmentId ?? null,
      retainLoginEmployeeId: after.retainUser?.employeeId ?? null,
      retainServiceReference: after.retainService?.reference ?? null,
      retainServiceStatus: after.retainService?.status ?? null,
      retainServiceDriverId: after.retainService?.currentDriverId ?? null,
      kamalCode: after.kamalEmployee?.code ?? null,
      leftoverEmp000002: after.leftoverEmp000002?.code ?? null,
      leftoverEmp000006: after.leftoverEmp000006?.code ?? null,
      auditLogsKept: after.auditLogsKept,
      quettaKaleemCodes: after.quettaKaleemCodes
    }
  }, null, 2));

  await client.close();
  if (!after.targetEmployeeGone || !after.targetProfileGone || after.quettaKaleemCodes.length !== 1 || after.quettaKaleemCodes[0]?.code !== 'EMP-000004') {
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

// اختبارات هوية البصمة (الفرع + الكود) بمحاكاة كاملة بلا قاعدة
// بيانات حية: كود مكرر بين فرعين لا يختلط أبدًا في الاستيراد أو
// المعالجة، وغير المحسوم يبقى غير مرتبط بحالته الصريحة.
// التشغيل: node --test modules/attendance/biometric-identity.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = { store: null, queries: [] };
function resetStore() {
  state.queries = [];
  state.store = {
    employees: [
      { EmployeeID: 1, BioEmployeeID: 501, BranchID: 1, FullName: 'أحمد فرع أول', Department: 'الإنتاج', Status: 'نشط' },
      { EmployeeID: 5, BioEmployeeID: 501, BranchID: 2, FullName: 'سارة فرع ثان', Department: 'المبيعات', Status: 'نشط' },
      { EmployeeID: 2, BioEmployeeID: 502, BranchID: 1, FullName: 'منى وحيدة الكود', Department: 'المبيعات', Status: 'نشط' },
    ],
    logs: [],
    attendance: [],
  };
}
resetStore();

class FakeRequest {
  constructor() { this.p = {}; }
  input(name, _type, value) { this.p[name] = value; return this; }
  async query(rawText) {
    const text = rawText.replace(/\s+/g, ' ');
    const s = state.store;
    const p = this.p;
    state.queries.push(text);
    if (text.includes('COL_LENGTH') || text.includes('UX_BiometricLog')
      || text.includes('UPDATE bl')) return { recordset: [] };
    if (text.includes('Audit_Log')) return { recordset: [] };
    if (text.includes('FROM Payroll') || text.includes('FROM PayrollRuns')) {
      return { recordset: [] };
    }
    if (text.includes('INSERT INTO BiometricLog')) {
      s.logs.push({
        BiometricCode: p.code, DeviceBiometricCode: p.deviceCode,
        EmployeeID: p.employeeId, BranchID: p.branchId,
        LogDate: String(p.date).slice(0, 10), LogTime: p.time,
        SourceFile: p.sourceFile, ImportedBy: p.importedBy,
        ImportStatus: p.importStatus, ImportError: p.importError,
      });
      return { recordset: [] };
    }
    if (text.includes('FROM BiometricLog') && text.includes('BETWEEN @minDate')) {
      return { recordset: s.logs.map((r) => ({ ...r })) };
    }
    if (text.includes('FROM BiometricLog')) {
      const date = String(p.date).slice(0, 10);
      return { recordset: s.logs.filter((r) => r.LogDate === date).map((r) => ({ ...r })) };
    }
    if (text.includes('FROM EmployeeShifts')) return { recordset: [] };
    if (text.includes('FROM DailyExemptions')) return { recordset: [] };
    if (text.includes('FROM Calendar')) return { recordset: [] };
    if (text.includes('INSERT INTO Attendance')) {
      s.attendance.push({
        AttendanceID: s.attendance.length + 1, BiometricCode: p.code,
        LogDate: String(p.date).slice(0, 10), TimeIn: p.timeIn, TimeOut: p.timeOut,
        Status: p.status,
      });
      return { recordset: [] };
    }
    if (text.includes('UPDATE Attendance')) {
      const row = s.attendance.find((a) => a.AttendanceID === p.id);
      if (row) { row.BiometricCode = p.code; row.Status = p.status; }
      return { recordset: [] };
    }
    if (text.includes('FROM Attendance')) {
      const date = String(p.date).slice(0, 10);
      return { recordset: s.attendance.filter((a) => a.LogDate === date).map((a) => ({ ...a })) };
    }
    if (text.includes('BioEmployeeID IN (')) {
      const m = text.match(/BioEmployeeID IN \(([0-9,]+)\)/);
      const codes = m ? m[1].split(',').map(Number) : [];
      return { recordset: s.employees.filter((e) => codes.includes(e.BioEmployeeID)) };
    }
    if (text.includes('FROM Employees')) {
      let rows = s.employees;
      if (p.employeeId != null) rows = rows.filter((e) => e.EmployeeID === p.employeeId);
      return { recordset: rows.map((e) => ({ ...e })) };
    }
    throw new Error(`unstubbed query: ${text.slice(0, 180)}`);
  }
}
const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: 'Int', Date: 'Date', DateTime: 'DateTime', Bit: 'Bit', MAX: 'MAX',
  Char: () => 'Char', VarChar: () => 'VarChar', NVarChar: () => 'NVarChar',
  Decimal: () => 'Decimal',
};
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool, getPool: () => fakePool },
};

const identity = require('./biometric-identity');
const biometric = require('./biometric.queries');

const csv = (lines) => Buffer.from(['BiometricCode,LogDate,LogTime', ...lines].join('\n'), 'utf8');

test('حسم الكود: بفرع يُحسم داخله، وبلا فرع المكرر ملتبس والوحيد مرتبط', () => {
  resetStore();
  const index = identity.buildEmployeeCodeIndex(state.store.employees);
  assert.equal(identity.resolveDeviceCode(index, 501, 2).employee.EmployeeID, 5);
  assert.equal(identity.resolveDeviceCode(index, 501, 1).employee.EmployeeID, 1);
  assert.equal(identity.resolveDeviceCode(index, 501, null).status, 'Ambiguous');
  assert.equal(identity.resolveDeviceCode(index, 502, null).employee.EmployeeID, 2);
  assert.equal(identity.resolveDeviceCode(index, 502, 2).status, 'BranchMismatch');
  assert.equal(identity.resolveDeviceCode(index, 999, 1).status, 'Unlinked');
  assert.equal(identity.attributePunch(
    { BiometricCode: 501, DeviceBiometricCode: 501, EmployeeID: null, BranchID: null }, index,
  ), null);
  assert.equal(identity.attributePunch(
    { BiometricCode: 501, DeviceBiometricCode: 501, EmployeeID: null, BranchID: 2 }, index,
  ).EmployeeID, 5);
  assert.equal(identity.attributeAttendanceRow({ BiometricCode: 501 }, index), null);
  assert.equal(identity.attributeAttendanceRow({ BiometricCode: 10000005 }, index).EmployeeID, 5);
  assert.deepEqual(
    identity.attendanceCodesForEmployee(state.store.employees[0], index), [10000001],
  );
  assert.deepEqual(
    identity.attendanceCodesForEmployee(state.store.employees[2], index), [10000002, 502],
  );
});

test('استيراد بفرع مختار: البصمة لموظف الفرع وحده بمفتاحه الداخلي وحضوره وحده', async () => {
  resetStore();
  identity._resetReadyForTests();
  const result = await biometric.importBiometricFile({
    buffer: csv(['501,2026-12-01,08:00:00', '501,2026-12-01,17:00:00']),
    fileName: 'attlog.csv', branchId: 2, username: 'admin',
  });
  assert.equal(result.linkedCount, 2);
  assert.equal(result.ambiguousCount, 0);
  assert.ok(state.store.logs.every((r) => r.EmployeeID === 5
    && r.BranchID === 2 && r.DeviceBiometricCode === 501
    && r.BiometricCode === 10000005 && r.ImportStatus === 'Linked'
    && r.SourceFile === 'attlog.csv' && r.ImportedBy === 'admin'));
  assert.deepEqual(state.store.attendance.map((a) => a.BiometricCode), [10000005]);
});

test('استيراد بلا فرع وكود مكرر: تُحفظ ملتبسة غير مرتبطة ولا حضور لأحد', async () => {
  resetStore();
  identity._resetReadyForTests();
  const result = await biometric.importBiometricFile({
    buffer: csv(['501,2026-12-02,08:00:00', '501,2026-12-02,17:00:00']),
    fileName: 'attlog.csv', username: 'admin',
  });
  assert.equal(result.linkedCount, 0);
  assert.equal(result.ambiguousCount, 2);
  assert.ok(state.store.logs.every((r) => r.EmployeeID === null
    && r.BranchID === null && r.DeviceBiometricCode === 501
    && r.BiometricCode === 501 && r.ImportStatus === 'Ambiguous'
    && /مكرر في أكثر من فرع/.test(r.ImportError)));
  assert.equal(state.store.attendance.length, 0);
});

test('استيراد كود معروف في فرع آخر وكود غير معروف: حالتان صريحتان بلا ربط', async () => {
  resetStore();
  identity._resetReadyForTests();
  const result = await biometric.importBiometricFile({
    buffer: csv(['502,2026-12-03,08:00:00', '999,2026-12-03,08:05:00']),
    fileName: 'attlog.csv', branchId: 2, username: 'admin',
    processAfterImport: false,
  });
  assert.equal(result.linkedCount, 0);
  assert.equal(result.unlinkedCount, 2);
  const byCode = new Map(state.store.logs.map((r) => [r.DeviceBiometricCode, r]));
  assert.equal(byCode.get(502).ImportStatus, 'BranchMismatch');
  assert.equal(byCode.get(502).BranchID, 2);
  assert.equal(byCode.get(999).ImportStatus, 'Unlinked');
  assert.ok(state.store.logs.every((r) => r.EmployeeID === null));
});

test('معالجة قديمة: فرع+كود لصاحبه، والوحيد لصاحبه، والملتبس بلا فرع لأحد', async () => {
  resetStore();
  identity._resetReadyForTests();
  state.store.logs = [
    { BiometricCode: 501, DeviceBiometricCode: 501, EmployeeID: null, BranchID: 2, LogDate: '2026-12-04', LogTime: '08:00:00' },
    { BiometricCode: 501, DeviceBiometricCode: 501, EmployeeID: null, BranchID: 2, LogDate: '2026-12-04', LogTime: '17:00:00' },
    { BiometricCode: 501, DeviceBiometricCode: 501, EmployeeID: null, BranchID: null, LogDate: '2026-12-04', LogTime: '09:00:00' },
    { BiometricCode: 502, DeviceBiometricCode: null, EmployeeID: null, BranchID: null, LogDate: '2026-12-04', LogTime: '08:05:00' },
    { BiometricCode: 502, DeviceBiometricCode: null, EmployeeID: null, BranchID: null, LogDate: '2026-12-04', LogTime: '17:05:00' },
  ];
  const day = await biometric.processDay({
    date: '2026-12-04', generateCoverage: false, username: 'admin',
  });
  assert.equal(day.success, true);
  assert.deepEqual(
    state.store.attendance.map((a) => a.BiometricCode).sort((a, b) => a - b),
    [10000002, 10000005],
  );
});

test('التعبئة الآمنة: ربط غير الملتبس فقط، ووسم الملتبس، وتخطي المتعارض، وبلا حضور أو رواتب', async () => {
  resetStore();
  const captured = [];
  const pool = {
    request: () => ({
      input() { return this; },
      async query(text) { captured.push(text); return { recordset: [] }; },
    }),
  };
  await identity.backfillBiometricIdentity(pool);
  const all = captured.join('\n');
  assert.match(all, /DeviceBiometricCode INT NULL/);
  assert.match(all, /UX_BiometricLog_Branch_Code_DateTime/);
  assert.match(all, /OwnerCount = 1/);
  assert.match(all, /N'Ambiguous'/);
  assert.match(all, /N'BranchMismatch'/);
  assert.match(all, /NOT EXISTS/);
  assert.doesNotMatch(all, /UPDATE Attendance|UPDATE Payroll|DELETE FROM/);
});

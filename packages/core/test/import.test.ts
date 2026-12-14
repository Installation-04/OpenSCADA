import { describe, expect, it } from 'vitest';
import { csvCell, importTagsCsv, parseCsv, tagsToYaml } from '../src/index.js';
import { parse } from 'yaml';

describe('parseCsv / csvCell', () => {
  it('handles quotes, commas, newlines in cells, CRLF and BOM', () => {
    const rows = parseCsv('﻿a,"b,1","say ""hi"""\r\nx,"multi\nline",z\r\n\r\n');
    expect(rows).toEqual([
      ['a', 'b,1', 'say "hi"'],
      ['x', 'multi\nline', 'z'],
    ]);
  });
  it('keeps empty cells and a last line without newline', () => {
    expect(parseCsv('a,,c\nd,e,')).toEqual([
      ['a', '', 'c'],
      ['d', 'e', ''],
    ]);
  });
  it('escapes cells and defuses spreadsheet formulas', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "x"')).toBe('"say ""x"""');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell(-5, false)).toBe('-5');
    expect(csvCell(undefined)).toBe('');
  });
});

describe('importTagsCsv — generic profile', () => {
  const csv = [
    'name,address,type,unit,description,access,scan,min,max,groups',
    'Tank1/Level,40001,float32,%,Level,,500ms,0,100,Tank1;Process',
    'Pump1/Cmd,00001,bool,,Start,readwrite,,,,',
    'Bad/Type,1,float99,,,,,,,',
    'Tank1/Level,40002,float32,,,,,,,',
  ].join('\n');
  it('maps columns, defaults the connection and reports skipped rows', () => {
    const r = importTagsCsv(csv, { profile: 'generic', connection: 'plc1', scan: '1s' });
    expect(r.tags).toHaveLength(2);
    expect(r.tags[0]).toMatchObject({
      name: 'Tank1/Level',
      connection: 'plc1',
      address: '40001',
      type: 'float32',
      unit: '%',
      access: 'read',
      scan: '500ms',
      range: { min: 0, max: 100 },
      groups: ['Tank1', 'Process'],
    });
    expect(r.tags[1]).toMatchObject({ access: 'readwrite', scan: '1s' });
    expect(r.warnings.join('\n')).toMatch(/unknown type "float99"/);
    expect(r.warnings.join('\n')).toMatch(/duplicate tag "Tank1\/Level"/);
  });
  it('requires the essential columns', () => {
    expect(() => importTagsCsv('name,unit\nA,%', { profile: 'generic', connection: 'c' })).toThrow(
      /"address" column/,
    );
  });
  it('produces YAML that the loader schema accepts', () => {
    const r = importTagsCsv(csv, { profile: 'generic', connection: 'plc1' });
    const doc = parse(tagsToYaml(r.tags)) as { schema: string; tags: unknown[] };
    expect(doc.schema).toBe('openscada/tags/v1');
    expect(doc.tags).toHaveLength(2);
  });
});

describe('importTagsCsv — studio5000 profile (synthetic file)', () => {
  const csv = [
    'remark,CSV Import-Export',
    'remark,Version = RSLogix 5000 v32.00',
    'remark,Owner = ,  Exported = Thu Dec 10 12:00:00 2026',
    '0.3',
    'TYPE,SCOPE,NAME,DESCRIPTION,DATATYPE,SPECIFIER,ATTRIBUTES',
    'TAG,,Tank1_Level,"Level, in %",REAL,,"(RADIX := Float, Constant := false, ExternalAccess := Read/Write)"',
    'TAG,,Pump1_Run,Pump running,BOOL,,"(RADIX := Decimal, Constant := false, ExternalAccess := Read Only)"',
    'TAG,,Secret,Hidden,DINT,,"(RADIX := Decimal, Constant := false, ExternalAccess := None)"',
    'TAG,,Timer1,A timer,TIMER,,"(Constant := false, ExternalAccess := Read/Write)"',
    'TAG,MainProgram,Count,Counter,DINT,,"(RADIX := Decimal, Constant := false, ExternalAccess := Read/Write)"',
    'COMMENT,,Tank1_Level,"a member comment",,.0,',
    'ALIAS,,Alias1,An alias,,Tank1_Level,',
  ].join('\n');
  const r = importTagsCsv(csv, { profile: 'studio5000', connection: 'plc1', scan: '1s' });

  it('imports atomic tags with types, access, descriptions and program scope', () => {
    expect(r.tags.map((t) => [t.name, t.address, t.type, t.access])).toEqual([
      ['Tank1_Level', 'Tank1_Level', 'float32', 'readwrite'],
      ['Pump1_Run', 'Pump1_Run', 'bool', 'read'],
      ['MainProgram/Count', 'Program:MainProgram.Count', 'int32', 'readwrite'],
    ]);
    expect(r.tags[0]).toMatchObject({ description: 'Level, in %', connection: 'plc1', scan: '1s' });
  });
  it('skips and reports structures, hidden tags and aliases', () => {
    const w = r.warnings.join('\n');
    expect(w).toMatch(/"Timer1" skipped — data type "TIMER"/);
    expect(w).toMatch(/"Secret" skipped — ExternalAccess is None/);
    expect(w).toMatch(/alias "Alias1" skipped/);
  });
  it('rejects files that are not tag exports', () => {
    expect(() => importTagsCsv('a,b\n1,2', { profile: 'studio5000', connection: 'c' })).toThrow(
      /Not a Studio 5000/,
    );
  });
});

import fs from 'node:fs';
import path from 'node:path';
import * as PE from 'pe-library';
import {Data,Resource} from 'resedit';

const dir=path.resolve(process.argv[2]||'runtime');
const exe=PE.NtExecutable.from(fs.readFileSync(path.join(dir,'electron.exe')),{ignoreCert:true});
const resources=PE.NtExecutableResource.from(exe);
for(const version of Resource.VersionInfo.fromEntries(resources.entries)){
  for(const lang of version.getAllLanguagesForStringValues()){
    version.setStringValues(lang,{ProductName:'AURAL',FileDescription:'AURAL',InternalName:'AURAL',OriginalFilename:'AURAL.exe'});
  }
  version.outputToResourceEntries(resources.entries);
}
const icon=Data.IconFile.from(fs.readFileSync(new URL('../lyrics-cli/src-tauri/icons/icon.ico',import.meta.url)));
const group=Resource.IconGroupEntry.fromEntries(resources.entries)[0];
if(group)Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,icon.icons.map(i=>i.data));
resources.outputResource(exe);
fs.writeFileSync(path.join(dir,'AURAL.exe'),Buffer.from(exe.generate()));

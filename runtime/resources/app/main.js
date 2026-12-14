'use strict';
const {app}=require('electron');
if(!process.env.LBX_CLI || !process.env.LBX_DATA){app.exit(0);}
else {
  app.setName('AURAL');
  app.setPath('userData',process.env.LBX_DATA);
  process.env.LBX_BASE=__dirname;
  delete process.env.LBX_RUNNING;
  require('./main/index.js');
}

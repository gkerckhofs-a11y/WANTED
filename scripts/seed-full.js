const {seedAll}=require("./seed-lib"); seedAll().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});

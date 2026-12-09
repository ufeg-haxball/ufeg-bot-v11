const {failure,createQueue,safeError}=require('../errors');
function createMongoDriver(settings,{client:injectedClient}={}) {
  const {MongoClient}=require('mongodb');
  const client=injectedClient ?? new MongoClient(settings.url,{maxPoolSize:5,minPoolSize:0,
    serverSelectionTimeoutMS:settings.timeoutMs,connectTimeoutMS:settings.timeoutMs,
    timeoutMS:settings.timeoutMs,tls:settings.tls,...(settings.caFile?{tlsCAFile:settings.caFile}:{})});
  const queue=createQueue();let connection,collection,closePromise,topologyChecked=false;
  function classify(error){return /Timeout/u.test(error?.name || '')?failure('request_timeout'):safeError(error);}
  async function open(create=false) {
    connection ??=client.connect();await connection;
    const db=client.db(settings.name);
    if(!topologyChecked) {
      const hello=await db.admin().command({hello:1});
      if(!hello.setName && hello.msg!=='isdbgrid')throw failure('mongodb_replica_set_required');
      topologyChecked=true;
    }
    if(!collection) {
      if(!await db.listCollections({name:'ufeg_records'},{nameOnly:true}).hasNext()) {
        if(!create)throw failure('database_schema_not_installed');
        try{await db.createCollection('ufeg_records');}catch(error){if(error.code!==48)throw error;}
      }
      collection=db.collection('ufeg_records');
    }
  }
  return {
    setup:()=>queue.run(async()=>{
      try{await open(true);await collection.updateOne({_id:'_meta/mutex'},{$setOnInsert:{value:'0',revision:0}},{upsert:true});}
      catch(error){throw classify(error);}
    }),
    transaction:fn=>queue.run(async()=>{
      let session;
      try {
        await open();session=client.startSession();
        return await session.withTransaction(async()=>{
          const lock=await collection.updateOne({_id:'_meta/mutex'},{$inc:{revision:1}},{session});
          if(lock.matchedCount!==1)throw failure('database_schema_not_installed');
          return fn({
            async get(key){return (await collection.findOne({_id:key},{session}))?.value ?? null;},
            async set(key,value){
              if(value===null)await collection.deleteOne({_id:key},{session});
              else await collection.updateOne({_id:key},{$set:{value}},{session,upsert:true});
            },
            async scan(prefix){return (await collection.find({_id:{$gte:prefix,$lt:prefix+'\uffff'}},{session})
              .sort({_id:1}).toArray()).map(row=>({record_key:row._id,value:row.value}));},
          });
        },{readPreference:'primary',readConcern:{level:'snapshot'},writeConcern:{w:'majority'},
          maxCommitTimeMS:settings.timeoutMs,timeoutMS:settings.timeoutMs});
      }catch(error){throw classify(error);}finally{await session?.endSession();}
    }),
    close(){return closePromise ??=queue.close(()=>client.close());},
  };
}
module.exports={createMongoDriver};

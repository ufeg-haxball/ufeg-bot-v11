function failure(code='database_error') {return Object.assign(new Error(code),{code});}
const domain=Symbol('database-domain-error');
function domainFailure(code){return Object.assign(failure(code),{[domain]:true});}
function safeError(error) {
  if(error?.[domain])return error;
  const known=['database_closed','database_queue_full','database_schema_not_installed',
    'database_schema_incompatible','database_key_mismatch','database_initialization_conflict',
    'request_timeout','invalid_document_path','invalid_document_value','unsupported_database_operation',
    'mongodb_replica_set_required','database_in_use','database_file_corrupt',
    'database_file_missing','database_key_missing','database_write_failed'];
  return known.includes(error?.code)?error:failure();
}
function createQueue(max=256) {
  let tail=Promise.resolve(),count=0,closed=false;
  return {
    run(job) {
      if(closed)return Promise.reject(failure('database_closed'));
      if(count>=max)return Promise.reject(failure('database_queue_full'));
      count++;
      const promise=tail.then(job);
      tail=promise.catch(()=>{}).finally(()=>{count--;});
      return promise;
    },
    async close(job) {closed=true;await tail;return job();},
  };
}
module.exports={failure,domainFailure,safeError,createQueue};

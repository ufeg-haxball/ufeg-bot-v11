const fs=require('node:fs');
const path=require('node:path');
const API=require('node-haxball')();
const { createSlideSystem }=require('../../src/football/players/slide.system');
const { configureSlideTrailStadium }=require('../../src/football/players/slide-trail.system');

function createReplaySlideRoom({ map='match', config={}, onSlideStart }={}) {
  let native, slide, tick=0;
  const writes=[],inputs=[],collisions=[];
  const callbacks={
    onGameTick(){tick++;slide.handleGameTick();},
    onPlayerBallKick(id){slide.handlePlayerBallKick(id);},
    onCollisionDiscVsDisc(...args){collisions.push({tick,args});slide.handleCollisionDiscVsDisc(...args);},
    onPlayerLeave(p){slide.handlePlayerLeave(p);},
    onPlayerTeamChange(id){slide.handlePlayerTeamChange(id);},
    onGamePauseChange(value){slide.handleGamePauseChange(value);},
    onPositionsReset(){slide.resetAll({clearCooldowns:true});},
    onGameStop(){slide.resetAll({clearCooldowns:true});},
    onStadiumChange(){slide.resetAll({clearCooldowns:true});},
  };
  native=API.Room.sandbox(callbacks,{requestAnimationFrame:()=>0,cancelAnimationFrame(){}});
  native.setSimulationSpeed(0);
  function input(value,id=7){
    const message={byId:id,input:value};
    if(slide.handleOperationReceived(API.OperationType.SendInput,message)!==false){
      inputs.push({tick,id,input:message.input});native.playerInput(message.input,id);
    }
    return message.input;
  }
  const room={
    get players(){return native.state.players;},get stadium(){return native.state.stadium;},
    get gameState(){return native.gameState;},
    getPlayer:id=>native.state.getPlayer(id),getPlayerDisc:id=>native.state.getPlayer(id)?.disc,
    getBall:()=>native.gameState?.physicsState.discs[0],getDisc:id=>native.gameState?.physicsState.discs[id],
    setDiscProperties:(id,p)=>native.setDiscProperties(id,0,p,0),
    setPlayerDiscProperties(id,p){writes.push({tick,id,...p});native.setDiscProperties(id,1,p,0);},
    setPlayerAvatar:(id,value,headless)=>native.setPlayerAvatar(headless,value,id),
    fakeSendPlayerInput:(value,id)=>input(value,id),sendAnnouncement(){},
  };
  slide=createSlideSystem({getRoom:()=>room,OperationType:API.OperationType,
    onSlideStart,
    config:{...config,cooldownSeconds:0,penaltyAreaCooldownSeconds:0},
    runAfterGameTick:callback=>API.Utils.runAfterGameTick(callback)});
  const names={match:'match/ufeg-real-soccer.hbs',little_match:'little_match/ufeg-real-soccer-4v4.hbs',
    warmup:'warmup/ufeg-real-soccer-warmup.hbs'};
  const stadium=configureSlideTrailStadium(API.Utils.parseStadium(fs.readFileSync(
    path.resolve(__dirname,'../../assets/maps',names[map]),'utf8')));
  native.setCurrentStadium(stadium,0);
  native.playerJoin(7,'SlideReplay','tr',null,'local','test');native.setPlayerTeam(7,1,0);native.startGame(0);
  async function steps(count=1){for(let i=0;i<count;i++){native.runSteps(1);await Promise.resolve();await Promise.resolve();}}
  async function ready(){
    room.setPlayerDiscProperties(7,{x:-22,y:0,xspeed:0,yspeed:0});
    input(16);await steps(2);input(0);
    room.setDiscProperties(0,{x:-700,y:-400,xspeed:0,yspeed:0});
    room.setPlayerDiscProperties(7,{x:0,y:0,xspeed:1,yspeed:0});
    writes.length=0;inputs.length=0;
  }
  const player=()=>room.getPlayer(7),state=()=>slide.getState().players.get(7);
  return {room,native,slide,writes,inputs,collisions,input,steps,ready,player,state,
    get tick(){return tick;},
    close(){slide.resetAll({clearCooldowns:true});native.destroy();}};
}
module.exports={createReplaySlideRoom};

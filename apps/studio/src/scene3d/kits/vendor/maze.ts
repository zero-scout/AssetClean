/*
Copyright (c) 2012-now(), Ondrej Zara
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

	* Redistributions of source code must retain the above copyright notice,
	  this list of conditions and the following disclaimer.
	* Redistributions in binary form must reproduce the above copyright notice,
	  this list of conditions and the following disclaimer in the documentation
	  and/or other materials provided with the distribution.
	* Neither the name of Ondrej Zara nor the names of its contributors may be used
	  to endorse or promote products derived from this software without specific
	  prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY
OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

*/
// Adapted from rot.js src/map/ellermaze.ts (46782e248c2db9d379a5e4f13bb8323f18dff04b).
// A local RNG and a returned grid keep consecutive projects independent.
type List = number[];

/**
 * Join lists with "i" and "i+1"
 */
function addToList(i: number, L: List, R: List) {
	R[L[i+1]] = R[i];
	L[R[i]] = L[i+1];
	R[i] = i+1;
	L[i+1] = i;
}

/**
 * Remove "i" from its list
 */
function removeFromList(i: number, L: List, R: List) {
	R[L[i]] = R[i];
	L[R[i]] = L[i];
	R[i] = i;
	L[i] = i;
}

/**
 * Maze generator - Eller's algorithm
 * See http://homepages.cwi.nl/~tromp/maze.html for explanation
 */
export function ellerMaze(width:number, height:number, random:()=>number) {
const map=Array.from({length:width},()=>Array<number>(height).fill(1));
let w = Math.ceil((width-2)/2);

		let rand = 9/24;

		let L: List = [];
		let R: List = [];

		for (let i=0;i<w;i++) {
			L.push(i);
			R.push(i);
		}
		L.push(w-1); /* fake stop-block at the right side */

		let j;
		for (j=1;j+3<height;j+=2) {
			/* one row */
			for (let i=0;i<w;i++) {
				/* cell coords (will be always empty) */
				let x = 2*i+1;
				let y = j;
				map[x][y] = 0;

				/* right connection */
				if (i != L[i+1] && random() > rand) {
					addToList(i, L, R);
					map[x+1][y] = 0;
				}

				/* bottom connection */
				if (i != L[i] && random() > rand) {
					/* remove connection */
					removeFromList(i, L, R);
				} else {
					/* create connection */
					map[x][y+1] = 0;
				}
			}
		}

		/* last row */
		for (let i=0;i<w;i++) {
			/* cell coords (will be always empty) */
			let x = 2*i+1;
			let y = j;
			map[x][y] = 0;

			/* right connection */
			if (i != L[i+1] && (i == L[i] || random() > rand)) {
				/* dig right also if the cell is separated, so it gets connected to the rest of maze */
				addToList(i, L, R);
				map[x+1][y] = 0;
			}

			removeFromList(i, L, R);
		}


return map;
}
